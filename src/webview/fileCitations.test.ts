import assert from "node:assert/strict";
import test from "node:test";
import {
  findTextCitations,
  formatCitationTooltip,
  parseCitationHref,
  parseInlineCitation,
  resolveCitationCandidates,
  toWorkspaceSearchGlob,
} from "./fileCitations.ts";

test("parseInlineCitation parses path with line, range, column, hash, and parenthetical lines", () => {
  assert.deepEqual(
    parseInlineCitation("gerenciamento-estoque/src/main/java/modelo/dao/impl/Conexao.java:40-51"),
    {
      path: "gerenciamento-estoque/src/main/java/modelo/dao/impl/Conexao.java",
      line: 40,
      endLine: 51,
    },
  );
  assert.deepEqual(
    parseInlineCitation("gerenciamento-estoque/src/main/java/modelo/dao/impl/Conexao.java:45"),
    {
      path: "gerenciamento-estoque/src/main/java/modelo/dao/impl/Conexao.java",
      line: 45,
    },
  );
  assert.deepEqual(parseInlineCitation("src/webview/webviewMain.ts:120:4"), {
    path: "src/webview/webviewMain.ts",
    line: 120,
    column: 4,
  });
  assert.deepEqual(parseInlineCitation("src/webview/webviewMain.ts#L40-L51"), {
    path: "src/webview/webviewMain.ts",
    line: 40,
    endLine: 51,
  });
  assert.deepEqual(parseInlineCitation("src/webview/webviewMain.ts#40"), {
    path: "src/webview/webviewMain.ts",
    line: 40,
  });
  assert.deepEqual(parseInlineCitation("src/foo/Conexao.java (lines 40-51)"), {
    path: "src/foo/Conexao.java",
    line: 40,
    endLine: 51,
  });
  assert.deepEqual(parseInlineCitation("src/foo/Conexao.java (linha 45)"), {
    path: "src/foo/Conexao.java",
    line: 45,
  });
  assert.deepEqual(parseInlineCitation("Conexao.java:42–44"), {
    path: "Conexao.java",
    line: 42,
    endLine: 44,
  });
  assert.deepEqual(parseInlineCitation("main.c:18"), {
    path: "main.c",
    line: 18,
  });
});

test("parseInlineCitation parses bare file paths and unambiguous filenames", () => {
  assert.deepEqual(
    parseInlineCitation("gerenciamento-estoque/src/main/java/modelo/dao/impl/Conexao.java"),
    {
      path: "gerenciamento-estoque/src/main/java/modelo/dao/impl/Conexao.java",
    },
  );
  assert.deepEqual(parseInlineCitation("Conexao.java"), {
    path: "Conexao.java",
  });
  assert.deepEqual(parseInlineCitation("package.json"), {
    path: "package.json",
  });
  assert.deepEqual(parseInlineCitation("Dockerfile"), {
    path: "Dockerfile",
  });
  assert.deepEqual(parseInlineCitation("docker/Dockerfile:12"), {
    path: "docker/Dockerfile",
    line: 12,
  });
});

test("parseInlineCitation rejects ordinary code expressions, Java class literals, and URLs", () => {
  for (const nonCitation of [
    "Conexao.class",
    "getInstance()",
    "isClosed()",
    "SQLException",
    "conexaoSingleton = new Conexao();",
    "urlConexao",
    "inicializarSchema()",
    "SQL_CRIAR_TABELA",
    "connection.createStatement()",
    "java.sql",
    "java.util.List",
    "this.connection",
    "rect.h",
    "application/json",
    "read/write",
    "@types/node",
    "https://github.com/6qat/rea-deepwiki/blob/main/package.json",
    "http://localhost:11434/api/generate",
  ]) {
    assert.equal(parseInlineCitation(nonCitation), null, `expected null for ${nonCitation}`);
  }
});

test("parseCitationHref parses command links, file URIs, and relative markdown links", () => {
  assert.deepEqual(
    parseCitationHref(
      `command:deepwiki.openFileCitation?${encodeURIComponent(JSON.stringify(["src/foo.ts", 42]))}`,
    ),
    { path: "src/foo.ts", line: 42 },
  );
  assert.deepEqual(parseCitationHref("file:///home/user/repo/src/Conexao.java#L40-L51"), {
    path: "/home/user/repo/src/Conexao.java",
    line: 40,
    endLine: 51,
  });
  assert.deepEqual(parseCitationHref("file:///C:/repo/src/Conexao.java#L12"), {
    path: "C:/repo/src/Conexao.java",
    line: 12,
  });
  assert.deepEqual(
    parseCitationHref("gerenciamento-estoque/src/main/java/modelo/dao/impl/Conexao.java:40-51"),
    {
      path: "gerenciamento-estoque/src/main/java/modelo/dao/impl/Conexao.java",
      line: 40,
      endLine: 51,
    },
  );
  assert.equal(parseCitationHref("https://example.com/src/Conexao.java:40"), null);
  assert.equal(parseCitationHref("#section-heading"), null);
  assert.equal(parseCitationHref("mailto:dev@example.com"), null);
});

test("findTextCitations extracts inline citations from prose without touching URLs or code terms", () => {
  const text =
    "See gerenciamento-estoque/src/main/java/modelo/dao/impl/Conexao.java:40-51 and Conexao.java:45, not Conexao.class or https://example.com/src/Conexao.java:10.";
  const found = findTextCitations(text);
  assert.equal(found.length, 2);
  assert.deepEqual(found[0]?.citation, {
    path: "gerenciamento-estoque/src/main/java/modelo/dao/impl/Conexao.java",
    line: 40,
    endLine: 51,
  });
  assert.equal(text.slice(found[0]!.start, found[0]!.end), found[0]!.raw);
  assert.deepEqual(found[1]?.citation, {
    path: "Conexao.java",
    line: 45,
  });
});

test("formatCitationTooltip formats en and pt-BR tooltips", () => {
  assert.equal(
    formatCitationTooltip({ path: "src/Conexao.java", line: 40, endLine: 51 }, "en"),
    "Open src/Conexao.java (lines 40-51)",
  );
  assert.equal(
    formatCitationTooltip({ path: "src/Conexao.java", line: 45 }, "pt-BR"),
    "Abrir src/Conexao.java (linha 45)",
  );
  assert.equal(formatCitationTooltip({ path: "src/Conexao.java" }, "en"), "Open src/Conexao.java");
});

test("resolveCitationCandidates prioritizes current symbol, workspace folders, stripped folder prefix, and sibling path", () => {
  const folders = [{ name: "gerenciamento-estoque", fsPath: "/work/gerenciamento-estoque" }];
  const current = {
    fsPath: "/work/gerenciamento-estoque/src/main/java/modelo/dao/impl/Conexao.java",
    relativePath: "src/main/java/modelo/dao/impl/Conexao.java",
  };

  // Prefixed with workspace folder name (matches the user's multi-folder / subfolder case)
  const prefixed = resolveCitationCandidates(
    "gerenciamento-estoque/src/main/java/modelo/dao/impl/Conexao.java",
    folders,
    current,
  );
  assert.equal(prefixed[0], current.fsPath);
  assert.ok(
    prefixed.includes("/work/gerenciamento-estoque/src/main/java/modelo/dao/impl/Conexao.java"),
  );

  // Basename-only citation of current file resolves straight to current symbol file
  const basenameOnly = resolveCitationCandidates("Conexao.java", folders, current);
  assert.equal(basenameOnly[0], current.fsPath);

  // Sibling file resolves relative to workspace and current symbol directory
  const sibling = resolveCitationCandidates("ProdutoDAO.java", folders, current);
  assert.ok(
    sibling.includes("/work/gerenciamento-estoque/src/main/java/modelo/dao/impl/ProdutoDAO.java"),
  );
});

test("toWorkspaceSearchGlob normalizes leading dot-slash and escapes glob chars", () => {
  assert.equal(
    toWorkspaceSearchGlob("./src/routes/[id]/page.tsx"),
    "**/src/routes/\\[id\\]/page.tsx",
  );
});
