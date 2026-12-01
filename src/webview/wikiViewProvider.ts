import * as vscode from "vscode";
import { sendPromptToHermes } from "../hermes/hermesHandoff";
import { AIProviderFactory, currentArticleModel } from "../providers/aiProvider";
import { ArticleSession } from "../session/articleSession";
import type {
  DeepWikiSymbol,
  ExtensionToWebviewMessage,
  OutputLanguage,
  WebviewToExtensionMessage,
} from "../types";
import { getDeepWikiWebviewContent } from "./deepwikiHtml";
import { resolveCitationCandidates, toWorkspaceSearchGlob } from "./fileCitations";
import { DEFAULT_MODEL } from "./modelList";
import { ModelStore } from "./modelStore";

const FALLBACK_MODELS_KEY = "deepwiki.fallbackModels";

const wikiHermesMessages = {
  opened: "Opened new chat in Hermes Studio. Question context copied to clipboard.",
  notInstalled: "Hermes Studio extension is not installed or active. Context copied to clipboard.",
};

function getOutputLanguage(): OutputLanguage {
  const lang = vscode.workspace.getConfiguration("deepwiki").get<string>("outputLanguage", "en");
  return lang === "pt-BR" ? "pt-BR" : "en";
}

function sharedPrefixLength(a: string, b: string): number {
  const max = Math.min(a.length, b.length);
  let i = 0;
  while (i < max && a[i] === b[i]) i++;
  return i;
}

function configTargetFor(
  config: vscode.WorkspaceConfiguration,
  key: string,
): vscode.ConfigurationTarget {
  const inspected = config.inspect(key);
  if (inspected?.workspaceValue !== undefined) {
    return vscode.ConfigurationTarget.Workspace;
  }
  return vscode.ConfigurationTarget.Global;
}

export class DeepWikiViewProvider implements vscode.WebviewViewProvider {
  public static readonly viewType = "deepwiki.wikiView";

  private _view?: vscode.WebviewView;
  private _panel?: vscode.WebviewPanel;
  private readonly _session: ArticleSession;
  private readonly _modelStore: ModelStore;
  private _fallbackModels: string[];

  constructor(
    private readonly _extensionUri: vscode.Uri,
    private readonly _globalState?: vscode.Memento,
  ) {
    const storedFallback = this._globalState?.get<string[]>(FALLBACK_MODELS_KEY, []);
    this._fallbackModels = Array.isArray(storedFallback) ? storedFallback : [];

    this._modelStore = new ModelStore({
      readConfig: () => {
        const config = vscode.workspace.getConfiguration("deepwiki");
        const inspectedModels = config.inspect<string[]>("models");
        const hasExplicitSavedModels =
          inspectedModels?.globalValue !== undefined ||
          inspectedModels?.workspaceValue !== undefined ||
          inspectedModels?.workspaceFolderValue !== undefined;
        const rawModels = config.get<string[]>("models", []);
        return {
          currentModel: config.get<string>("model", DEFAULT_MODEL),
          savedModels: Array.isArray(rawModels) ? rawModels : [],
          hasExplicitSavedModels,
        };
      },
      writeModels: async (models) => {
        const config = vscode.workspace.getConfiguration("deepwiki");
        await config.update("models", models, configTargetFor(config, "models"));
      },
      writeCurrentModel: async (model) => {
        const config = vscode.workspace.getConfiguration("deepwiki");
        await config.update("model", model, configTargetFor(config, "model"));
      },
      readFallbackModels: () => this._fallbackModels,
      writeFallbackModels: async (models) => {
        this._fallbackModels = [...models];
        await this._globalState?.update(FALLBACK_MODELS_KEY, this._fallbackModels);
      },
    });

    this._session = new ArticleSession({
      createProvider: (model) => AIProviderFactory.createProvider(model),
      emit: (message) => this.postToAllWebviews(message),
      getFollowupAction: () =>
        vscode.workspace.getConfiguration("deepwiki").get<string>("followupAction", "inline"),
      writeClipboard: (text) => vscode.env.clipboard.writeText(text),
      sendToHermes: async (promptText) => {
        await sendPromptToHermes(promptText, wikiHermesMessages);
      },
      warn: (message) => {
        vscode.window.showWarningMessage(message);
      },
      info: (message) => {
        vscode.window.showInformationMessage(message);
      },
      getModel: () => currentArticleModel(),
    });
  }

  public resolveWebviewView(
    webviewView: vscode.WebviewView,
    _context: vscode.WebviewViewResolveContext,
    _token: vscode.CancellationToken,
  ): void {
    this._view = webviewView;

    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this._extensionUri, "media")],
    };

    webviewView.webview.html = getDeepWikiWebviewContent(
      webviewView.webview,
      this._extensionUri,
      getOutputLanguage(),
      this._modelStore.readState(),
    );

    this.setupMessageListener(webviewView.webview);

    this._session.restore();
  }

  public openInEditorTab(): void {
    if (this._panel) {
      this._panel.reveal(vscode.ViewColumn.Beside);
      return;
    }

    this._panel = vscode.window.createWebviewPanel(
      "deepwiki.editorTab",
      "DeepWiki",
      vscode.ViewColumn.Beside,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [vscode.Uri.joinPath(this._extensionUri, "media")],
      },
    );

    this._panel.iconPath = vscode.Uri.joinPath(this._extensionUri, "media", "deepwiki.svg");

    this._panel.webview.html = getDeepWikiWebviewContent(
      this._panel.webview,
      this._extensionUri,
      getOutputLanguage(),
      this._modelStore.readState(),
    );

    this.setupMessageListener(this._panel.webview);

    this._panel.onDidDispose(() => {
      this._panel = undefined;
    });

    this._session.restore();
  }

  private setupMessageListener(webview: vscode.Webview): void {
    webview.onDidReceiveMessage(async (msg: WebviewToExtensionMessage) => {
      switch (msg.type) {
        case "ready":
          webview.postMessage({ type: "setLanguage", language: getOutputLanguage() });
          webview.postMessage({ type: "setModelState", ...this._modelStore.readState() });
          this._session.restore();
          break;
        case "openFileLocation":
          await this.handleOpenFileLocation(msg.uri, msg.line, msg.column);
          break;
        case "openFileCitation":
          await this.handleOpenFileCitation(msg.path, msg.line, msg.endLine, msg.column);
          break;
        case "historySelect":
          this._session.navigateTo(msg.index);
          break;
        case "copyMarkdown":
          await vscode.env.clipboard.writeText(msg.markdown);
          vscode.window.showInformationMessage(
            getOutputLanguage() === "pt-BR"
              ? "Markdown do DeepWiki copiado para a área de transferência."
              : "DeepWiki markdown copied to clipboard.",
          );
          break;
        case "refresh":
          await this.refreshCurrentArticle();
          break;
        case "selectModel":
          await this.updateModelState(() => this._modelStore.select(msg.model));
          break;
        case "addModel":
          await this.updateModelState(() => this._modelStore.add(msg.model));
          break;
        case "deleteModel":
          await this.updateModelState(() => this._modelStore.delete(msg.model));
          break;
        case "followupClick":
        case "askCustomQuestion":
          await this._session.handleFollowup(msg.question, msg.qaId);
          break;
        case "openInHermes":
          await this._session.sendToHermes(msg.question, msg.answer);
          break;
      }
    });
  }

  private async updateModelState(update: () => Promise<unknown>): Promise<void> {
    try {
      await update();
    } catch (err: any) {
      vscode.window.showErrorMessage(`Failed to update DeepWiki model: ${err?.message ?? err}`);
    } finally {
      this.syncModelState();
    }
  }

  public syncModelState(): void {
    this.postToAllWebviews({ type: "setModelState", ...this._modelStore.readState() });
  }

  public async setOutputLanguage(language: string): Promise<void> {
    const lang: OutputLanguage = language === "pt-BR" ? "pt-BR" : "en";
    this.postToAllWebviews({ type: "setLanguage", language: lang });
    if (this._session.currentArticle) {
      await this.refreshCurrentArticle();
    }
  }

  public async loadSymbol(symbol: DeepWikiSymbol, pushHistory = true): Promise<void> {
    if (this._view) {
      this._view.show?.(true);
    } else {
      await vscode.commands.executeCommand("deepwiki.wikiView.focus");
    }

    await this._session.loadSymbol(symbol, pushHistory);
  }

  /** Regenerates the article on screen. Returns false when there is none. */
  public async refreshCurrentArticle(): Promise<boolean> {
    return this._session.refreshCurrentArticle();
  }

  private async handleOpenFileLocation(
    uriString: string,
    line: number,
    column: number = 1,
  ): Promise<void> {
    try {
      const uri = vscode.Uri.parse(uriString);
      const doc = await vscode.workspace.openTextDocument(uri);
      const pos = new vscode.Position(Math.max(0, line - 1), Math.max(0, column - 1));
      await vscode.window.showTextDocument(doc, {
        selection: new vscode.Range(pos, pos),
        preview: false,
      });
    } catch (err: any) {
      vscode.window.showErrorMessage(`Failed to open file: ${err.message}`);
    }
  }

  private async handleOpenFileCitation(
    citationPath: string,
    line?: number,
    endLine?: number,
    column?: number,
  ): Promise<void> {
    try {
      const targetUri = await this.resolveCitationUri(citationPath);
      if (!targetUri) {
        vscode.window.showErrorMessage(`Could not find cited file: ${citationPath}`);
        return;
      }

      const doc = await vscode.workspace.openTextDocument(targetUri);
      const options: vscode.TextDocumentShowOptions = { preview: false };

      if (line !== undefined && doc.lineCount > 0) {
        const startLineIdx = Math.min(Math.max(0, line - 1), doc.lineCount - 1);
        if (endLine !== undefined && endLine >= line) {
          const endLineIdx = Math.min(Math.max(startLineIdx, endLine - 1), doc.lineCount - 1);
          const endChar = doc.lineAt(endLineIdx).text.length;
          options.selection = new vscode.Range(startLineIdx, 0, endLineIdx, endChar);
        } else {
          const colIdx = Math.max(0, (column ?? 1) - 1);
          const pos = new vscode.Position(startLineIdx, colIdx);
          options.selection = new vscode.Range(pos, pos);
        }
      }

      await vscode.window.showTextDocument(doc, options);
    } catch (_err: any) {
      vscode.window.showErrorMessage(`Could not find cited file: ${citationPath}`);
    }
  }

  private async resolveCitationUri(citationPath: string): Promise<vscode.Uri | undefined> {
    const folders = (vscode.workspace.workspaceFolders ?? []).map((folder) => ({
      name: folder.name,
      fsPath: folder.uri.fsPath,
    }));

    const currentSymbol = this._session.currentArticle?.symbol;
    const symbolContext = currentSymbol
      ? {
          fsPath: vscode.Uri.parse(currentSymbol.uri).fsPath,
          relativePath: currentSymbol.relativePath,
        }
      : undefined;

    for (const candidatePath of resolveCitationCandidates(citationPath, folders, symbolContext)) {
      const candidateUri = vscode.Uri.file(candidatePath);
      try {
        await vscode.workspace.fs.stat(candidateUri);
        return candidateUri;
      } catch {
        // try next candidate
      }
    }

    const glob = toWorkspaceSearchGlob(citationPath);
    const matches = await vscode.workspace.findFiles(glob, "**/node_modules/**", 5);
    if (matches.length === 0) return undefined;
    if (matches.length === 1 || !symbolContext) return matches[0];

    // Prefer the match closest in path prefix to the currently viewed symbol.
    const currentNormalized = symbolContext.fsPath.replaceAll("\\", "/");
    return matches.reduce((best, item) =>
      sharedPrefixLength(item.fsPath.replaceAll("\\", "/"), currentNormalized) >
      sharedPrefixLength(best.fsPath.replaceAll("\\", "/"), currentNormalized)
        ? item
        : best,
    );
  }

  private postToAllWebviews(message: ExtensionToWebviewMessage): void {
    if (this._view) {
      this._view.webview.postMessage(message);
    }
    if (this._panel) {
      this._panel.webview.postMessage(message);
    }
  }
}
