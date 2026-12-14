import { beforeEach, describe, expect, it, vi } from 'vitest'
import { readModuleExports } from './ecmascript-module-exports'
import {
  clearComposerPsr4Cache,
  findPhpLocalSymbolImport,
  findRustLocalSymbolImport,
  parseComposerPsr4Json
} from './language-import-resolvers'
import {
  clearDefinitionResolutionCache,
  resolveSymbolDefinitions,
  type DefinitionSearchHost
} from './symbol-definition-resolver'
import { resolveSymbolHoverPreview } from './symbol-hover-resolver'
import { clearTsconfigPathsCache } from './tsconfig-paths-resolver'
import { scoreWorkspaceSymbolMatch, searchWorkspaceSymbols } from './workspace-symbol-resolver'

function createInMemoryHost(files: Record<string, string>): DefinitionSearchHost {
  return {
    searchFiles: async () => ({ files: [], totalMatches: 0, truncated: false }),
    readFile: async (p) => (files[p] ? { content: files[p] } : null),
    pathsExist: async (paths) => paths.map((p) => p in files)
  }
}

describe('Cmd+Click / F12 on own declaration -> Show Usages', () => {
  beforeEach(() => {
    clearDefinitionResolutionCache()
  })

  it('returns sole own declaration for F12 (triggering Monaco Show Usages) while keeping Hover silent on own declaration', async () => {
    const searchFiles = vi.fn(async () => ({ files: [], totalMatches: 0, truncated: false }))
    const host: DefinitionSearchHost = {
      searchFiles,
      readFile: async () => null,
      pathsExist: async () => []
    }
    const source = `export function buildOrder(id: string) {\n  return id\n}\n`
    const req = {
      worktreePath: '/repo',
      filePath: '/repo/src/order.ts',
      relativePath: 'src/order.ts',
      languageId: 'typescript',
      sourceText: source,
      lineText: `export function buildOrder(id: string) {`,
      lineNumber: 1,
      column: 20,
      symbolName: 'buildOrder'
    }

    const defTargets = await resolveSymbolDefinitions(req, host)
    expect(defTargets).toHaveLength(1)
    expect(defTargets[0]?.line).toBe(1)
    expect(defTargets[0]?.column).toBe(17)

    const hover = await resolveSymbolHoverPreview(req, host, () => 'typescript')
    expect(hover).toBeNull()
    expect(searchFiles).not.toHaveBeenCalled()

    // Same-line bindings + usage must NOT poison cache between columns.
    const sameLineSrc = `const x = 1; function f() { const x = 2; return x }\n`
    const firstDecl = await resolveSymbolDefinitions(
      {
        worktreePath: '/repo',
        filePath: '/repo/src/same.ts',
        relativePath: 'src/same.ts',
        languageId: 'typescript',
        sourceText: sameLineSrc,
        lineText: sameLineSrc.trimEnd(),
        lineNumber: 1,
        column: 7,
        symbolName: 'x'
      },
      host
    )
    const usageJump = await resolveSymbolDefinitions(
      {
        worktreePath: '/repo',
        filePath: '/repo/src/same.ts',
        relativePath: 'src/same.ts',
        languageId: 'typescript',
        sourceText: sameLineSrc,
        lineText: sameLineSrc.trimEnd(),
        lineNumber: 1,
        column: 49,
        symbolName: 'x'
      },
      host
    )
    expect(firstDecl.map((t) => t.column)).toEqual([7])
    expect(usageJump.map((t) => t.column)).toEqual([7, 35])
  })
})

describe('Multi-hop barrel re-exports (F12 + Hover)', () => {
  beforeEach(() => {
    clearDefinitionResolutionCache()
    clearTsconfigPathsCache()
  })

  it.each([
    {
      name: 'ignores template text that looks like a named re-export',
      barrel: [
        'const example = `',
        "export { pay } from './other.js';",
        '`;',
        'export function pay(amount) {}'
      ].join('\n'),
      target: 'index.js:4',
      signature: 'export function pay(amount) {}'
    },
    {
      name: 'prefers a multiline exported binding to a wildcard re-export',
      barrel: "export const\n  pay = (amount) => amount;\nexport * from './other.js';",
      target: 'index.js:2',
      signature: 'pay = (amount) => amount;'
    },
    {
      name: 'prefers a named re-export to a private same-named declaration',
      barrel: "function pay() {}\nexport { pay } from './other.js';",
      target: 'other.js:1',
      signature: 'export function pay(legacy) {}'
    },
    {
      name: 'follows a re-export on a first line too long for the minified-source guard',
      barrel: `export { pay } from './other.js'; export const banner = '${'x'.repeat(4100)}';`,
      target: 'other.js:1',
      signature: 'export function pay(legacy) {}'
    },
    {
      name: 'follows a re-export after a syntax error',
      barrel: "const broken = {\nexport { pay } from './other.js';",
      target: 'other.js:1',
      signature: 'export function pay(legacy) {}'
    },
    {
      name: 'follows a re-export with import attributes',
      barrel: "export { pay } from './other.js' with { type: 'module' };",
      target: 'other.js:1',
      signature: 'export function pay(legacy) {}'
    },
    {
      name: 'follows a star re-export into an export after a syntax error',
      barrel: "export * from './other.js';",
      other: 'const broken = {\nexport function pay(legacy) {}',
      target: 'other.js:2',
      signature: 'export function pay(legacy) {}'
    }
  ])('$name', async ({ barrel, other = 'export function pay(legacy) {}', target, signature }) => {
    const host = createInMemoryHost({ '/repo/index.js': barrel, '/repo/other.js': other })
    const request = {
      worktreePath: '/repo',
      filePath: '/repo/app.js',
      relativePath: 'app.js',
      languageId: 'javascript',
      sourceText: "import { pay } from './index.js';\npay(1);",
      lineText: 'pay(1);',
      lineNumber: 2,
      column: 2,
      symbolName: 'pay',
      disableWorkspaceSearch: true
    }

    const definitions = await resolveSymbolDefinitions(request, host)
    const hover = await resolveSymbolHoverPreview(request, host, () => 'javascript')
    expect({
      definitions: definitions.map((definition) => `${definition.relativePath}:${definition.line}`),
      hover: hover?.locationLabel,
      signature: hover?.signature
    }).toEqual({ definitions: [target], hover: target, signature })
  })

  it.each([
    {
      name: 'prefers an exported local to a same-named type re-export',
      barrel: "export const User = 1\nexport type { User } from './other'",
      other: 'export type User = { id: string }',
      symbolName: 'User',
      target: 'index.ts:1:14'
    },
    {
      name: 'follows a star re-export into a declaration exported by a bare export line',
      barrel: "export * from './other'",
      other: 'export\nconst pay = 1',
      symbolName: 'pay',
      target: 'other.ts:2:7'
    },
    {
      name: 'prefers a local exported by a bare export line to a star re-export',
      barrel: "export\nfunction pay() {}\nexport * from './other'",
      other: 'export const pay = 1',
      symbolName: 'pay',
      target: 'index.ts:2:10'
    }
  ])('$name', async ({ barrel, other, symbolName, target }) => {
    const host = createInMemoryHost({ '/repo/index.ts': barrel, '/repo/other.ts': other })
    const lineText = `${symbolName}()`

    const definitions = await resolveSymbolDefinitions(
      {
        worktreePath: '/repo',
        filePath: '/repo/app.ts',
        relativePath: 'app.ts',
        languageId: 'typescript',
        sourceText: `import { ${symbolName} } from './index'\n${lineText}`,
        lineText,
        lineNumber: 2,
        column: 2,
        symbolName,
        disableWorkspaceSearch: true
      },
      host
    )
    expect(
      definitions.map(
        (definition) => `${definition.relativePath}:${definition.line}:${definition.column}`
      )
    ).toEqual([target])
  })

  it('follows 2-hop export * and aliased named re-exports without workspace ripgrep and terminates on cycles', async () => {
    const files: Record<string, string> = {
      '/repo/src/index.ts': `export * from './sub'\n`,
      '/repo/src/sub/index.ts': `export { internalFormat as publicFormat } from './impl'\nexport { default as DefaultWidget } from './widget'\n`,
      '/repo/src/sub/impl.ts': `/** Formats public payloads. */\nexport function internalFormat(x: string): string { return x }\n`,
      '/repo/src/sub/widget.ts': `export default function WidgetCard() { return null }\n`,
      '/repo/src/cycle-a.ts': `export * from './cycle-b'\n`,
      '/repo/src/cycle-b.ts': `export * from './cycle-a'\n`
    }
    const searchFiles = vi.fn(async () => ({ files: [], totalMatches: 0, truncated: false }))
    const host: DefinitionSearchHost = {
      searchFiles,
      readFile: async (p) => (files[p] ? { content: files[p] } : null),
      pathsExist: async (paths) => paths.map((p) => p in files)
    }

    const caller = `import { publicFormat, DefaultWidget } from './index'\npublicFormat('hi')\nDefaultWidget()\n`
    const publicFormatRequest = {
      worktreePath: '/repo',
      filePath: '/repo/src/app.ts',
      relativePath: 'src/app.ts',
      languageId: 'typescript',
      sourceText: caller,
      lineText: `publicFormat('hi')`,
      lineNumber: 2,
      column: 3,
      symbolName: 'publicFormat'
    }
    const aliased = await resolveSymbolDefinitions(publicFormatRequest, host)
    expect(aliased.map((t) => `${t.relativePath}:${t.line}`)).toEqual(['src/sub/impl.ts:2'])
    // Plain hover follows one re-export, so this two-hop chain shows nothing.
    expect(
      await resolveSymbolHoverPreview(publicFormatRequest, host, () => 'typescript')
    ).toBeNull()

    const defaultReexport = await resolveSymbolDefinitions(
      {
        worktreePath: '/repo',
        filePath: '/repo/src/app.ts',
        relativePath: 'src/app.ts',
        languageId: 'typescript',
        sourceText: caller,
        lineText: `DefaultWidget()`,
        lineNumber: 3,
        column: 3,
        symbolName: 'DefaultWidget'
      },
      host
    )
    expect(defaultReexport[0]?.relativePath).toBe('src/sub/widget.ts')
    expect(defaultReexport[0]?.line).toBe(1)
    expect(searchFiles).not.toHaveBeenCalled()

    // Circular barrel must terminate cleanly without hanging.
    const cycleCaller = `import { missingSym } from './cycle-a'\nmissingSym()\n`
    const cycleRes = await resolveSymbolDefinitions(
      {
        worktreePath: '/repo',
        filePath: '/repo/src/c.ts',
        relativePath: 'src/c.ts',
        languageId: 'typescript',
        sourceText: cycleCaller,
        lineText: `missingSym()`,
        lineNumber: 2,
        column: 2,
        symbolName: 'missingSym',
        disableWorkspaceSearch: true
      },
      host
    )
    expect(cycleRes).toEqual([])
  })
})

describe('Rust, PHP (PSR-4), and Go same-package direct resolution', () => {
  beforeEach(() => {
    clearDefinitionResolutionCache()
    clearComposerPsr4Cache()
  })

  it('resolves Rust crate:: / super:: / mod imports directly for F12 and Hover', async () => {
    const rustImport = findRustLocalSymbolImport(
      `use crate::net::frame::parse_frame;\nuse super::util::{run as exec_run};\n`,
      'crates/core/src/client/mod.rs',
      'parse_frame'
    )
    expect(rustImport?.importedName).toBe('parse_frame')
    expect(rustImport?.candidates).toContain('crates/core/src/net/frame.rs')

    const superImport = findRustLocalSymbolImport(
      `use super::util::{run as exec_run};\n`,
      'crates/core/src/client/mod.rs',
      'exec_run'
    )
    expect(superImport?.importedName).toBe('run')
    expect(superImport?.candidates).toContain('crates/core/src/util.rs')

    const files: Record<string, string> = {
      '/repo/crates/core/src/net/frame.rs': `/// Parses a binary frame.\npub fn parse_frame(buf: &[u8]) -> usize { buf.len() }\n`,
      '/repo/crates/core/src/lib.rs': `pub struct RootConfig {}\n`,
      '/repo/crates/core/src/prelude.rs': `pub use crate::types::MyType;\n`
    }
    const searchFiles = vi.fn(async () => ({ files: [], totalMatches: 0, truncated: false }))
    const host: DefinitionSearchHost = {
      searchFiles,
      readFile: async (p) => (files[p] ? { content: files[p] } : null),
      pathsExist: async (paths) => paths.map((p) => p in files)
    }
    // `use crate::RootConfig;` resolves directly to `src/lib.rs`.
    const rootUse = findRustLocalSymbolImport(
      `use crate::RootConfig;\n`,
      'crates/core/src/client/mod.rs',
      'RootConfig'
    )
    expect(rootUse?.candidates).toContain('crates/core/src/lib.rs')

    // Re-exported `use crate::prelude::MyType` must NOT hijack Hover to prelude.rs:1.
    const reexportHover = await resolveSymbolHoverPreview(
      {
        worktreePath: '/repo',
        filePath: '/repo/crates/core/src/client/mod.rs',
        relativePath: 'crates/core/src/client/mod.rs',
        languageId: 'rust',
        sourceText: `use crate::prelude::MyType;\nfn f(_: MyType) {}\n`,
        lineText: `fn f(_: MyType) {}`,
        lineNumber: 2,
        column: 10,
        symbolName: 'MyType'
      },
      host,
      () => 'rust'
    )
    expect(reexportHover).toBeNull()
    const caller = `use crate::net::frame::parse_frame;\nfn main() { parse_frame(&[]); }\n`
    const hover = await resolveSymbolHoverPreview(
      {
        worktreePath: '/repo',
        filePath: '/repo/crates/core/src/client/mod.rs',
        relativePath: 'crates/core/src/client/mod.rs',
        languageId: 'rust',
        sourceText: caller,
        lineText: `fn main() { parse_frame(&[]); }`,
        lineNumber: 2,
        column: 15,
        symbolName: 'parse_frame'
      },
      host,
      () => 'rust'
    )
    expect(hover?.signature).toBe('pub fn parse_frame(buf: &[u8]) -> usize { buf.len() }')
    expect(hover?.docComment).toBe('Parses a binary frame.')
    expect(searchFiles).not.toHaveBeenCalled()
  })

  it('resolves PHP composer.json PSR-4 & __DIR__ require_once while rejecting absolute/traversal paths', async () => {
    const composerJson = JSON.stringify({
      autoload: {
        'psr-4': {
          'App\\Services\\': 'src/Services/',
          'Evil\\': '../../etc/'
        }
      }
    })
    const rules = parseComposerPsr4Json(composerJson)
    expect(rules.some((r) => r.namespacePrefix === 'Evil\\')).toBe(false)

    const files: Record<string, string> = {
      '/repo/composer.json': composerJson,
      '/repo/src/Services/InvoiceService.php': `<?php\n/** Sends invoices. */\nclass InvoiceService {}\n`
    }
    const host: DefinitionSearchHost = {
      searchFiles: vi.fn(async () => ({ files: [], totalMatches: 0, truncated: false })),
      readFile: async (p) => (files[p] ? { content: files[p] } : null),
      pathsExist: async (paths) => paths.map((p) => p in files)
    }
    const phpSource = `<?php\nuse App\\Services\\InvoiceService as Inv;\n$x = new Inv();\n`
    const hover = await resolveSymbolHoverPreview(
      {
        worktreePath: '/repo',
        filePath: '/repo/src/index.php',
        relativePath: 'src/index.php',
        languageId: 'php',
        sourceText: phpSource,
        lineText: `$x = new Inv();`,
        lineNumber: 3,
        column: 11,
        symbolName: 'Inv'
      },
      host,
      () => 'php'
    )
    expect(hover?.locationLabel).toBe('src/Services/InvoiceService.php:3')
    expect(hover?.docComment).toBe('Sends invoices.')

    // Absolute require_once without __DIR__ must be rejected; __DIR__ . '/helpers.php' allowed.
    const blockedAbs = await findPhpLocalSymbolImport(
      '/repo',
      'src/app.php',
      `<?php require_once '/etc/passwd.php';`,
      '',
      'fn',
      host.readFile
    )
    expect(blockedAbs).toBeNull()
    const allowedDir = await findPhpLocalSymbolImport(
      '/repo',
      'src/app.php',
      `<?php require_once __DIR__ . '/helpers.php';`,
      '',
      'fn',
      host.readFile
    )
    expect(allowedDir?.candidates).toEqual(['src/helpers.php'])

    // PHP 7+ group use (`use App\Services\{InvoiceService, PaymentService as Pay};`) resolves cleanly.
    const groupUseSource = `<?php\nuse App\\Services\\{InvoiceService, PaymentService as Pay};\n`
    const groupUse = await findPhpLocalSymbolImport(
      '/repo',
      'src/app.php',
      groupUseSource,
      groupUseSource,
      'Pay',
      host.readFile
    )
    expect(groupUse?.importedName).toBe('PaymentService')
    expect(groupUse?.candidates).toContain('src/Services/PaymentService.php')
  })

  describe('PHP use imports read from the syntax tree', () => {
    const phpFiles = {
      '/repo/composer.json': JSON.stringify({ autoload: { 'psr-4': { 'App\\': 'src/' } } }),
      '/repo/src/V1/Models/User.php': `<?php\nclass User {}\n`,
      '/repo/src/V2/Models/User.php': `<?php\nclass User {}\n`,
      '/repo/src/Traits/HasRoles.php': `<?php\ntrait HasRoles {}\n`,
      '/repo/src/Models/User.php': `<?php\nclass User {}\n`
    }
    const resolveIn = (
      sourceText: string,
      cursorLineMarker: string,
      symbolName = 'User',
      relativePath = 'src/index.php'
    ) => {
      const lines = sourceText.split('\n')
      const lineNumber = lines.findIndex((line) => line.includes(cursorLineMarker))
      return resolveSymbolDefinitions(
        {
          worktreePath: '/repo',
          filePath: `/repo/${relativePath}`,
          relativePath,
          languageId: 'php',
          sourceText,
          lineText: lines[lineNumber],
          lineNumber: lineNumber + 1,
          column: lines[lineNumber].lastIndexOf(symbolName) + 1,
          symbolName
        },
        createInMemoryHost(phpFiles)
      )
    }
    const commentedOutV1 = `<?php\n/*\nuse App\\V1\\Models\\User;\n*/\nuse App\\V2\\Models\\User;\n$u = new User();\n`

    it('ignores a use import inside a block comment', async () => {
      const targets = await resolveIn(commentedOutV1, 'new User')
      expect(targets.map((t) => t.relativePath)).toEqual(['src/V2/Models/User.php'])
    })

    it('ignores a commented-out use import when the cursor is on the live use line', async () => {
      const targets = await resolveIn(commentedOutV1, 'use App\\V2')
      expect(targets.map((t) => t.relativePath)).toEqual(['src/V2/Models/User.php'])
    })

    it('resolves a trait imported by a class-body use', async () => {
      const targets = await resolveIn(
        `<?php\nclass Account {\n  use App\\Traits\\HasRoles;\n  public $t = HasRoles::class;\n}\n`,
        'HasRoles::class',
        'HasRoles'
      )
      expect(targets.map((t) => t.relativePath)).toEqual(['src/Traits/HasRoles.php'])
    })

    it('resolves a use import inside a multi-line Blade @php block', async () => {
      const targets = await resolveIn(
        `@php\n    use App\\Models\\User;\n@endphp\n<p>{{ User::count() }}</p>\n`,
        'User::count',
        'User',
        'resources/views/users.blade.php'
      )
      expect(targets.map((t) => t.relativePath)).toEqual(['src/Models/User.php'])
    })

    it('ignores require_once paths inside comments', async () => {
      const files = {
        ...phpFiles,
        '/repo/src/Renderer.php': `<?php\nfunction render_view() {}\n`,
        '/repo/src/Old/Renderer.php': `<?php\nfunction render_view() {}\n`,
        '/repo/src/Old/StaticRenderer.php': `<?php\nfunction render_view() {}\n`,
        '/repo/src/Old/HashRenderer.php': `<?php\nfunction render_view() {}\n`
      }
      const source = [
        '<?php',
        `// Old bootstrap: require_once __DIR__ . '/Old/Renderer.php';`,
        '/*',
        `require_once __DIR__ . '/Old/StaticRenderer.php';`,
        '*/',
        `# require_once __DIR__ . '/Old/HashRenderer.php';`,
        `require_once __DIR__ . '/Renderer.php';`,
        'render_view();',
        ''
      ].join('\n')
      const lines = source.split('\n')
      const lineNumber = lines.findIndex((line) => line.includes('render_view()'))
      const targets = await resolveSymbolDefinitions(
        {
          worktreePath: '/repo',
          filePath: '/repo/src/index.php',
          relativePath: 'src/index.php',
          languageId: 'php',
          sourceText: source,
          lineText: lines[lineNumber],
          lineNumber: lineNumber + 1,
          column: lines[lineNumber].lastIndexOf('render_view') + 1,
          symbolName: 'render_view'
        },
        createInMemoryHost(files)
      )
      expect(targets.map((t) => t.relativePath)).toEqual(['src/Renderer.php'])
    })
  })

  it('resolves Go same-package sibling files via listDir without ripgrep (enabling Go Hover)', async () => {
    const files: Record<string, string> = {
      '/repo/pkg/server/router.go': `package server\n// NewRouter builds a router.\nfunc NewRouter() int { return 1 }\n`
    }
    const searchFiles = vi.fn(async () => ({ files: [], totalMatches: 0, truncated: false }))
    const host: DefinitionSearchHost = {
      searchFiles,
      readFile: async (p) => (files[p] ? { content: files[p] } : null),
      pathsExist: async () => [],
      listDir: async () => [
        { name: 'main.go', isDirectory: false },
        { name: 'router_test.go', isDirectory: false },
        { name: 'router.go', isDirectory: false }
      ]
    }
    const mainGo = `package server\nfunc boot() int { return NewRouter() }\n`
    const hover = await resolveSymbolHoverPreview(
      {
        worktreePath: '/repo',
        filePath: '/repo/pkg/server/main.go',
        relativePath: 'pkg/server/main.go',
        languageId: 'go',
        sourceText: mainGo,
        lineText: `func boot() int { return NewRouter() }`,
        lineNumber: 2,
        column: 27,
        symbolName: 'NewRouter'
      },
      host,
      () => 'go'
    )
    expect(hover?.signature).toBe('func NewRouter() int { return 1 }')
    expect(hover?.docComment).toBe('NewRouter builds a router.')
    expect(hover?.locationLabel).toBe('pkg/server/router.go:3')
    expect(searchFiles).not.toHaveBeenCalled()
  })
})

describe('Workspace symbol search (ripgrep + tree-sitter AST verification)', () => {
  it('ranks exact/prefix/camelCase symbols ahead of substring and test hits while ignoring comments and call sites', async () => {
    expect(scoreWorkspaceSymbolMatch('formatBanner', 'formatBanner')).toBeGreaterThan(
      scoreWorkspaceSymbolMatch('formatBannerHeader', 'formatBanner')
    )
    expect(scoreWorkspaceSymbolMatch('getBannerTitle', 'Banner')).toBeGreaterThan(
      scoreWorkspaceSymbolMatch('unbannered', 'Banner')
    )

    const files: Record<string, string> = {
      '/repo/src/banner.ts': [
        '// formatBanner comment',
        'export interface BannerConfig { id: string }',
        'export function formatBanner(x: string) { return x }',
        'formatBanner("call")'
      ].join('\n'),
      '/repo/src/banner.test.ts': `export function formatBannerMock() {}\n`
    }
    const hits = await searchWorkspaceSymbols(
      { worktreePath: '/repo', query: 'Banner' },
      {
        searchFiles: async () => ({
          files: [
            {
              filePath: '/repo/src/banner.test.ts',
              relativePath: 'src/banner.test.ts',
              matches: [
                {
                  line: 1,
                  column: 17,
                  matchLength: 6,
                  lineContent: 'export function formatBannerMock() {}'
                }
              ]
            },
            {
              filePath: '/repo/src/banner.ts',
              relativePath: 'src/banner.ts',
              matches: [
                {
                  line: 3,
                  column: 17,
                  matchLength: 6,
                  lineContent: 'export function formatBanner(x: string) { return x }'
                }
              ]
            }
          ],
          totalMatches: 2,
          truncated: false
        }),
        readFile: async (p) => (files[p] ? { content: files[p] } : null)
      }
    )

    // Exact/prefix impl declarations rank ahead of test mock; comments & calls excluded.
    expect(hits.map((h) => `${h.name}@${h.relativePath}:${h.line}`)).toEqual([
      'BannerConfig@src/banner.ts:2',
      'formatBanner@src/banner.ts:3',
      'formatBannerMock@src/banner.test.ts:1'
    ])
  })

  it('keeps a backslash in a POSIX result path while still slashing a Windows one', async () => {
    const hitFor = (worktreePath: string, filePath: string, relativePath: string) =>
      searchWorkspaceSymbols(
        { worktreePath, query: 'formatGuide' },
        {
          searchFiles: async () => ({
            files: [
              {
                filePath,
                relativePath,
                matches: [
                  {
                    line: 1,
                    column: 17,
                    matchLength: 11,
                    lineContent: 'export function formatGuide() {}'
                  }
                ]
              }
            ],
            totalMatches: 1,
            truncated: false
          }),
          readFile: async () => ({ content: 'export function formatGuide() {}\n' })
        }
      )

    const posixHits = await hitFor('/repo', '/repo/docs\\guide.ts', 'docs\\guide.ts')
    expect(posixHits.map((h) => h.relativePath)).toEqual(['docs\\guide.ts'])

    const windowsHits = await hitFor('C:\\repo', 'C:\\repo\\src\\guide.ts', 'src\\guide.ts')
    expect(windowsHits.map((h) => h.relativePath)).toEqual(['src/guide.ts'])
  })
})

describe('Code-review edge-case invariants', () => {
  beforeEach(() => {
    clearDefinitionResolutionCache()
    clearComposerPsr4Cache()
    clearTsconfigPathsCache()
  })

  it('enforces export visibility on wildcard barrels, diamond shorter-hop revisits, block comments, and export * as default', async () => {
    const linksFor = async (sourceText: string, symbolName: string) =>
      (await readModuleExports('javascript', sourceText, symbolName)).links
    expect(
      await linksFor(
        `/* export { runTask } from './old' */\nexport { runTask } from './cur'`,
        'runTask'
      )
    ).toEqual([{ specifier: './cur', exportedName: 'runTask' }])

    expect(await linksFor(`export * as default from './tools'`, 'default')).toEqual([
      { specifier: './tools', exportedName: 'default', isNamespace: true }
    ])

    // Wildcard export * skips private function runTask in internal.ts and resolves exported runTask in public.ts.
    const files: Record<string, string> = {
      '/repo/src/barrel.ts': `export * from './internal'\nexport * from './public'\n`,
      '/repo/src/internal.ts': `function runTask() { return 1 }\n`,
      '/repo/src/public.ts': `export function runTask() { return 2 }\n`
    }
    const host: DefinitionSearchHost = {
      searchFiles: vi.fn(async () => ({ files: [], totalMatches: 0, truncated: false })),
      readFile: async (p) => (files[p] ? { content: files[p] } : null),
      pathsExist: async (paths) => paths.map((p) => p in files)
    }
    const appSrc = `import { runTask } from './barrel'\nrunTask()\n`
    const targets = await resolveSymbolDefinitions(
      {
        worktreePath: '/repo',
        filePath: '/repo/src/app.ts',
        relativePath: 'src/app.ts',
        languageId: 'typescript',
        sourceText: appSrc,
        lineText: 'runTask()',
        lineNumber: 2,
        column: 2,
        symbolName: 'runTask',
        disableWorkspaceSearch: true
      },
      host
    )
    expect(targets.map((t) => `${t.relativePath}:${t.line}`)).toEqual(['src/public.ts:1'])

    // Diamond barrel: root -> a -> b exhausts hops, but root -> b -> impl fits within 2 hops.
    const diamondFiles: Record<string, string> = {
      '/repo/src/root.ts': `export * from './a'\nexport * from './b'\n`,
      '/repo/src/a.ts': `export * from './b'\n`,
      '/repo/src/b.ts': `export { buildIt } from './impl'\n`,
      '/repo/src/impl.ts': `export function buildIt() {}\n`
    }
    const diamondHost: DefinitionSearchHost = {
      searchFiles: vi.fn(async () => ({ files: [], totalMatches: 0, truncated: false })),
      readFile: async (p) => (diamondFiles[p] ? { content: diamondFiles[p] } : null),
      pathsExist: async (paths) => paths.map((p) => p in diamondFiles)
    }
    const diamondTargets = await resolveSymbolDefinitions(
      {
        worktreePath: '/repo',
        filePath: '/repo/src/use.ts',
        relativePath: 'src/use.ts',
        languageId: 'typescript',
        sourceText: `import { buildIt } from './root'\nbuildIt()\n`,
        lineText: 'buildIt()',
        lineNumber: 2,
        column: 2,
        symbolName: 'buildIt',
        disableWorkspaceSearch: true
      },
      diamondHost
    )
    expect(diamondTargets.map((t) => `${t.relativePath}:${t.line}`)).toEqual(['src/impl.ts:1'])
  })

  it('keeps Hover silent on shadowed declarations, resolves Rust mod foo to child file, supports Composer root mapping, and checks Go package membership & listDir recovery', async () => {
    const emptyHost: DefinitionSearchHost = {
      searchFiles: vi.fn(async () => ({ files: [], totalMatches: 0, truncated: false })),
      readFile: async () => null,
      pathsExist: async () => []
    }
    const shadowedSrc = `const value = 1\nfunction f() {\n  const value = 2\n  return value\n}\n`
    const hoverOnOuter = await resolveSymbolDefinitions(
      {
        worktreePath: '/repo',
        filePath: '/repo/src/s.ts',
        relativePath: 'src/s.ts',
        languageId: 'typescript',
        sourceText: shadowedSrc,
        lineText: 'const value = 1',
        lineNumber: 1,
        column: 7,
        symbolName: 'value',
        stopIfCursorOnOwnDefinition: true,
        disableWorkspaceSearch: true
      },
      emptyHost
    )
    expect(hoverOnOuter).toEqual([])

    const modMatch = findRustLocalSymbolImport(`mod foo;\n`, 'src/lib.rs', 'foo')
    expect(modMatch?.candidates).toEqual(['src/foo.rs', 'src/foo/mod.rs'])

    const rootRules = parseComposerPsr4Json(
      JSON.stringify({ autoload: { 'psr-4': { 'App\\': '' } } })
    )
    expect(rootRules).toEqual([{ namespacePrefix: 'App\\', directories: [''] }])

    let failOnce = true
    const goFiles: Record<string, string> = {
      '/repo/pkg/helper.go': `package p\nfunc helper() {}\n`,
      '/repo/pkg/helper_test.go': `package p_test\nfunc helper() {}\n`
    }
    const goHost: DefinitionSearchHost = {
      searchFiles: vi.fn(async () => ({ files: [], totalMatches: 0, truncated: false })),
      readFile: async (p) => (goFiles[p] ? { content: goFiles[p] } : null),
      pathsExist: async () => [],
      listDir: async () => {
        if (failOnce) {
          failOnce = false
          throw new Error('transient')
        }
        return [
          { name: 'main_test.go', isDirectory: false },
          { name: 'helper.go', isDirectory: false },
          { name: 'helper_test.go', isDirectory: false }
        ]
      }
    }
    const testGoSrc = `package p_test\nfunc TestX() { helper() }\n`
    // First call hits transient error (not cached as empty); second call recovers and matches package p_test only.
    const first = await resolveSymbolDefinitions(
      {
        worktreePath: '/repo',
        filePath: '/repo/pkg/main_test.go',
        relativePath: 'pkg/main_test.go',
        languageId: 'go',
        sourceText: testGoSrc,
        lineText: 'func TestX() { helper() }',
        lineNumber: 2,
        column: 17,
        symbolName: 'helper',
        disableWorkspaceSearch: true
      },
      goHost
    )
    expect(first).toEqual([])
    clearDefinitionResolutionCache()
    const recovered = await resolveSymbolDefinitions(
      {
        worktreePath: '/repo',
        filePath: '/repo/pkg/main_test.go',
        relativePath: 'pkg/main_test.go',
        languageId: 'go',
        sourceText: testGoSrc,
        lineText: 'func TestX() { helper() }',
        lineNumber: 2,
        column: 17,
        symbolName: 'helper',
        disableWorkspaceSearch: true
      },
      goHost
    )
    expect(recovered.map((t) => `${t.relativePath}:${t.line}`)).toEqual(['pkg/helper_test.go:2'])
  })
})
