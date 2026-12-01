import type { OutputLanguage } from "../types.ts";

export interface FileCitation {
  path: string;
  line?: number;
  endLine?: number;
  column?: number;
}

export interface TextCitationMatch {
  start: number;
  end: number;
  raw: string;
  citation: FileCitation;
}

export interface WorkspaceFolderLike {
  name: string;
  fsPath: string;
}

export interface CurrentSymbolContext {
  fsPath: string;
  relativePath: string;
}

const KNOWN_EXTENSIONLESS_FILES = new Set([
  "Dockerfile",
  "Makefile",
  "GNUmakefile",
  "Jenkinsfile",
  "Vagrantfile",
  "Procfile",
  "Gemfile",
  "Rakefile",
  "Brewfile",
  "Justfile",
]);

/**
 * Extensions safe to recognize as bare filenames (without a directory separator
 * or an explicit line number). Deliberately excludes `.class` (Java `Foo.class`),
 * single-letter extensions (`.c`, `.h`, `.r`, `.m`), and package/domain-like
 * suffixes (`.io`, `.net`, `.com`, `.org`, `.sql`, `.util`, `.lang`).
 */
const BARE_FILE_EXTENSIONS = new Set([
  "java",
  "ts",
  "tsx",
  "mts",
  "cts",
  "js",
  "jsx",
  "mjs",
  "cjs",
  "py",
  "pyi",
  "rs",
  "go",
  "rb",
  "php",
  "cs",
  "fs",
  "vb",
  "cpp",
  "cc",
  "cxx",
  "hpp",
  "hh",
  "hxx",
  "kt",
  "kts",
  "swift",
  "scala",
  "groovy",
  "gradle",
  "clj",
  "cljs",
  "ex",
  "exs",
  "erl",
  "hrl",
  "hs",
  "ml",
  "mli",
  "lua",
  "zig",
  "nim",
  "dart",
  "vue",
  "svelte",
  "astro",
  "html",
  "htm",
  "css",
  "scss",
  "sass",
  "less",
  "json",
  "jsonc",
  "json5",
  "yaml",
  "yml",
  "toml",
  "xml",
  "xsl",
  "xsd",
  "plist",
  "md",
  "mdx",
  "rst",
  "adoc",
  "txt",
  "csv",
  "tsv",
  "sh",
  "bash",
  "zsh",
  "fish",
  "ps1",
  "bat",
  "cmd",
  "cmake",
  "dockerfile",
  "proto",
  "graphql",
  "gql",
  "tf",
  "tfvars",
  "hcl",
  "prisma",
  "properties",
  "ini",
  "cfg",
  "conf",
  "env",
  "lock",
  "vsix",
]);

/**
 * Extensions allowed when a filename has NO directory separator, but DOES have
 * an explicit line number (e.g. `main.c:42`, `schema.sql:10-20`, `types.h#L8`).
 */
const LINE_QUALIFIED_EXTRA_EXTENSIONS = new Set([
  "c",
  "h",
  "m",
  "mm",
  "r",
  "s",
  "asm",
  "sql",
  "pl",
  "pm",
  "v",
  "sv",
  "vhd",
  "vhdl",
  "f",
  "f90",
  "d",
  "jl",
  "el",
  "lisp",
  "scm",
  "rkt",
  "nix",
  "awk",
  "sed",
]);

const URL_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//;
const NON_FILE_HREF_RE = /^(https?:|mailto:|tel:|javascript:|data:|vscode:|#)/i;
const DISALLOWED_PATH_CHARS_RE = /[\s(){}<>[\];=*?"',`]/;

// Matches:
//  - :40-51, :40–51, :40:12, :40:12-51:4, :40
//  - #L40-L51, #L40–L51, #L40, #40-51, #40
//  - (lines 40-51), (line 45), (linhas 40-51), (linha 45), (L40-L51), (L45)
const TRAILING_LOCATION_RE =
  /^(.*?)(?::(\d+)(?::(\d+))?(?:[-–](\d+)(?::\d+)?)?|#L?(\d+)(?:[-–]L?(\d+))?|\s*\((?:lines?|linhas?|L)\s*(\d+)(?:\s*[-–]\s*L?(\d+))?\))$/i;

function parsePositiveInt(raw?: string): number | undefined {
  if (!raw) return undefined;
  const parsed = Number.parseInt(raw, 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

function getBasename(filePath: string): string {
  const normalized = filePath.replaceAll("\\", "/");
  const idx = normalized.lastIndexOf("/");
  return idx >= 0 ? normalized.slice(idx + 1) : normalized;
}

function getExtension(basename: string): string | null {
  const dot = basename.lastIndexOf(".");
  if (dot <= 0 || dot === basename.length - 1) return null;
  return basename.slice(dot + 1).toLowerCase();
}

function isPlausibleFilePath(rawPath: string, hasLine: boolean): boolean {
  if (!rawPath || rawPath.length > 512) return false;
  if (URL_SCHEME_RE.test(rawPath)) return false;
  if (DISALLOWED_PATH_CHARS_RE.test(rawPath)) return false;
  if (rawPath.endsWith("/") || rawPath.endsWith("\\")) return false;

  // Reject Windows drive-only or colon inside path (except drive letter like C:\foo)
  const pathWithoutDrive = /^[a-zA-Z]:[\\/]/.test(rawPath) ? rawPath.slice(2) : rawPath;
  if (pathWithoutDrive.includes(":")) return false;

  const hasSeparator = rawPath.includes("/") || rawPath.includes("\\");
  const basename = getBasename(rawPath);
  if (!basename || basename === "." || basename === "..") return false;

  if (KNOWN_EXTENSIONLESS_FILES.has(basename)) return true;

  const ext = getExtension(basename);
  if (!ext || !/^[a-z0-9]{1,12}$/.test(ext)) return false;

  if (hasSeparator) {
    // Reject obvious pseudo-paths like `a/b.1` (purely numeric extension unless known)
    return !/^\d+$/.test(ext);
  }

  if (BARE_FILE_EXTENSIONS.has(ext)) {
    return true;
  }

  return hasLine && LINE_QUALIFIED_EXTRA_EXTENSIONS.has(ext);
}

function normalizePathSlashes(rawPath: string): string {
  return rawPath.trim().replaceAll("\\", "/");
}

function stripLeadingDotSlash(normalized: string): string {
  return normalized.replace(/^(?:\.\/)+/, "");
}

function buildCitation(
  rawPath: string,
  line?: number,
  endLine?: number,
  column?: number,
): FileCitation {
  const citation: FileCitation = { path: rawPath.trim() };
  if (line !== undefined) citation.line = line;
  if (endLine !== undefined && line !== undefined && endLine >= line) {
    citation.endLine = endLine;
  }
  if (column !== undefined && line !== undefined) {
    citation.column = column;
  }
  return citation;
}

/**
 * Parses an inline `<code>` span text into a `FileCitation`, or `null` if it is
 * ordinary code (e.g. `Conexao.class`, `getInstance()`, `SQLException`).
 */
export function parseInlineCitation(text: string): FileCitation | null {
  const trimmed = text.trim();
  if (!trimmed || trimmed.includes("\n")) return null;

  const locMatch = TRAILING_LOCATION_RE.exec(trimmed);
  if (locMatch) {
    const candidatePath = (locMatch[1] ?? "").trim();
    const line = parsePositiveInt(locMatch[2] ?? locMatch[5] ?? locMatch[7]);
    const column = parsePositiveInt(locMatch[3]);
    const endLine = parsePositiveInt(locMatch[4] ?? locMatch[6] ?? locMatch[8]);

    if (line !== undefined && isPlausibleFilePath(candidatePath, true)) {
      return buildCitation(candidatePath, line, endLine, column);
    }
  }

  if (isPlausibleFilePath(trimmed, false)) {
    return buildCitation(trimmed);
  }

  return null;
}

/**
 * Parses an `<a href="...">` value into a `FileCitation` when it points to a
 * local/workspace file (`command:deepwiki.openFileCitation?...`, `file://...`,
 * or relative file path with optional line/range).
 */
export function parseCitationHref(href: string): FileCitation | null {
  const trimmed = href.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith("command:deepwiki.openFileCitation")) {
    const query = trimmed.split("?")[1];
    if (!query) return null;
    try {
      const decoded = JSON.parse(decodeURIComponent(query)) as [string, number?, number?];
      if (!decoded?.[0] || typeof decoded[0] !== "string") return null;
      const line =
        typeof decoded[1] === "number" && decoded[1] > 0 ? Math.floor(decoded[1]) : undefined;
      const endLine =
        typeof decoded[2] === "number" && decoded[2] > 0 ? Math.floor(decoded[2]) : undefined;
      return buildCitation(decoded[0], line, endLine);
    } catch {
      return null;
    }
  }

  if (NON_FILE_HREF_RE.test(trimmed)) return null;

  if (/^file:\/\//i.test(trimmed)) {
    const hashIdx = trimmed.indexOf("#");
    const rawWithoutHash = hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed;
    const hashPart = hashIdx >= 0 ? trimmed.slice(hashIdx) : "";
    let filePath = rawWithoutHash.replace(/^file:\/\/(?:localhost)?/i, "");
    try {
      filePath = decodeURIComponent(filePath);
    } catch {
      // keep raw path if malformed escape
    }
    // Windows file:///C:/foo -> C:/foo
    if (/^\/[a-zA-Z]:\//.test(filePath)) {
      filePath = filePath.slice(1);
    }
    return parseInlineCitation(`${filePath}${hashPart}`);
  }

  if (URL_SCHEME_RE.test(trimmed)) return null;

  let decoded = trimmed;
  try {
    decoded = decodeURIComponent(trimmed);
  } catch {
    // keep raw href
  }

  return parseInlineCitation(decoded);
}

// Plain-text scanner: matches either a path with a directory separator and
// extension (with optional line/range) or a bare filename with an explicit
// `:line` / `#Lline` suffix.
const PLAIN_TEXT_CITATION_RE =
  /(?<![A-Za-z0-9_@:/\\.-])((?:\.{1,2}[\\/]|[a-zA-Z]:[\\/]|[\\/])?(?:[A-Za-z0-9_.-]+[\\/])+[A-Za-z0-9_.-]+\.[A-Za-z0-9]{1,12}(?::\d+(?::\d+)?(?:[-–]\d+(?::\d+)?)?|#L?\d+(?:[-–]L?\d+)?|\s*\((?:lines?|linhas?|L)\s*\d+(?:\s*[-–]\s*L?\d+)?\))?|[A-Za-z0-9_.-]+\.[A-Za-z0-9]{1,12}(?::\d+(?::\d+)?(?:[-–]\d+(?::\d+)?)?|#L?\d+(?:[-–]L?\d+)?))/gi;

/**
 * Finds file citations embedded in plain prose text (outside `<code>`, `<pre>`, `<a>`).
 */
export function findTextCitations(text: string): TextCitationMatch[] {
  if (!text) return [];
  const matches: TextCitationMatch[] = [];
  PLAIN_TEXT_CITATION_RE.lastIndex = 0;

  let match = PLAIN_TEXT_CITATION_RE.exec(text);
  while (match !== null) {
    const raw = match[1] ?? match[0];
    const start = match.index;
    const end = start + raw.length;

    // Avoid matching inside URLs like `https://example.com/path/file.js`
    const prefix = text.slice(Math.max(0, start - 10), start);
    if (!/:\/\/\S*$/.test(prefix)) {
      const citation = parseInlineCitation(raw);
      if (citation) {
        matches.push({ start, end, raw, citation });
      }
    }

    match = PLAIN_TEXT_CITATION_RE.exec(text);
  }

  return matches;
}

/**
 * Human-readable hover tooltip for a clickable file citation.
 */
export function formatCitationTooltip(
  citation: FileCitation,
  language: OutputLanguage = "en",
): string {
  const isPt = language === "pt-BR";
  const verb = isPt ? "Abrir" : "Open";
  if (
    citation.line !== undefined &&
    citation.endLine !== undefined &&
    citation.endLine > citation.line
  ) {
    return isPt
      ? `${verb} ${citation.path} (linhas ${citation.line}-${citation.endLine})`
      : `${verb} ${citation.path} (lines ${citation.line}-${citation.endLine})`;
  }
  if (citation.line !== undefined) {
    return isPt
      ? `${verb} ${citation.path} (linha ${citation.line})`
      : `${verb} ${citation.path} (line ${citation.line})`;
  }
  return `${verb} ${citation.path}`;
}

function joinFsPath(base: string, rel: string): string {
  const sep = base.includes("\\") && !base.includes("/") ? "\\" : "/";
  const cleanBase = base.replace(/[\\/]+$/, "");
  const cleanRel = rel.replace(/^[\\/]+/, "").replaceAll("/", sep);
  return `${cleanBase}${sep}${cleanRel}`;
}

function dirnameFsPath(filePath: string): string {
  const sep = filePath.includes("\\") && !filePath.includes("/") ? "\\" : "/";
  const normalized = filePath.replaceAll("\\", "/");
  const idx = normalized.lastIndexOf("/");
  if (idx <= 0) return filePath;
  return normalized.slice(0, idx).replaceAll("/", sep);
}

function isAbsoluteFsPath(filePath: string): boolean {
  return filePath.startsWith("/") || /^[a-zA-Z]:[\\/]/.test(filePath);
}

/**
 * Computes ordered, deduplicated filesystem path candidates for resolving a
 * cited file path against the current symbol and open workspace folders.
 */
export function resolveCitationCandidates(
  citationPath: string,
  workspaceFolders: readonly WorkspaceFolderLike[],
  currentSymbol?: CurrentSymbolContext,
): string[] {
  const trimmed = citationPath.trim();
  if (!trimmed) return [];

  const candidates: string[] = [];
  const seen = new Set<string>();
  const add = (candidate: string) => {
    if (!candidate) return;
    const key = candidate.replaceAll("\\", "/");
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push(candidate);
  };

  const normalized = stripLeadingDotSlash(normalizePathSlashes(trimmed));

  // 1. Direct match against the currently displayed symbol's file.
  if (currentSymbol) {
    const currentRel = stripLeadingDotSlash(normalizePathSlashes(currentSymbol.relativePath));
    const currentBase = getBasename(currentRel);
    if (
      normalized === currentRel ||
      currentRel.endsWith(`/${normalized}`) ||
      normalized.endsWith(`/${currentRel}`) ||
      (!normalized.includes("/") && normalized === currentBase)
    ) {
      add(currentSymbol.fsPath);
    }
  }

  // 2. Absolute path as given.
  if (isAbsoluteFsPath(trimmed)) {
    add(trimmed);
  }

  // 3. Relative to each workspace folder (and with optional leading folder-name prefix stripped).
  for (const folder of workspaceFolders) {
    add(joinFsPath(folder.fsPath, normalized));
    const folderPrefix = `${folder.name}/`;
    if (folder.name && normalized.startsWith(folderPrefix)) {
      add(joinFsPath(folder.fsPath, normalized.slice(folderPrefix.length)));
    }
  }

  // 4. Relative to the current symbol's directory (e.g. sibling file or `./Foo.java`).
  if (currentSymbol && !isAbsoluteFsPath(trimmed)) {
    add(joinFsPath(dirnameFsPath(currentSymbol.fsPath), normalized));
  }

  return candidates;
}

/**
 * Escapes glob metacharacters in a relative path for `vscode.workspace.findFiles`.
 */
export function toWorkspaceSearchGlob(citationPath: string): string {
  const normalized = stripLeadingDotSlash(normalizePathSlashes(citationPath));
  const escaped = normalized.replace(/[[\]{}*?]/g, "\\$&");
  return `**/${escaped}`;
}
