import { beforeEach, describe, expect, it, vi } from 'vitest'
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

describe('Multi-hop barrel re-exports (F12 + Hover)', () => {
  beforeEach(() => {
    clearDefinitionResolutionCache()
    clearTsconfigPathsCache()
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

    const firstImport = `import { publicFormat as format } from './index'`
    files['/repo/src/legacy.ts'] = 'export const publicFormat = 0'
    const sourceName = await resolveSymbolDefinitions(
      {
        ...publicFormatRequest,
        sourceText: `${firstImport}\nimport { publicFormat } from './legacy'`,
        lineText: firstImport,
        lineNumber: 1,
        column: firstImport.indexOf('publicFormat') + 1,
        disableWorkspaceSearch: true
      },
      host
    )
    expect(sourceName.map((t) => `${t.relativePath}:${t.line}`)).toEqual(['src/sub/impl.ts:2'])

    files['/repo/src/format.ts'] = [
      "import { internalFormat } from './sub/impl'",
      'export { internalFormat as publicFormat }',
      'function preview() { const internalFormat = 0; return internalFormat }'
    ].join('\n')
    const localExport = await resolveSymbolDefinitions(
      {
        ...publicFormatRequest,
        sourceText: "import { publicFormat } from './format'\npublicFormat('hi')",
        disableWorkspaceSearch: true
      },
      host
    )
    expect(localExport).toMatchObject([{ relativePath: 'src/sub/impl.ts', line: 2 }])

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

  it('distinguishes a Go version directory from a major version in the module name', async () => {
    const paths = ['catalog/open.go', 'catalog/v2/client.go']
    const files: Record<string, string> = {
      '/repo/catalog/open.go': 'package catalog\nfunc Open() {}\n',
      '/repo/catalog/v2/client.go': 'package catalog\nfunc Open() {}\n',
      '/repo/go.mod': '// Shop\r\nmodule "example.org/shop" // local\r\n'
    }
    const request = {
      worktreePath: '/repo',
      filePath: '/repo/caller.go',
      relativePath: 'caller.go',
      languageId: 'go',
      sourceText:
        'package main\nimport "example.org/shop/catalog/v2"\nfunc main() { catalog.Open() }\n',
      lineText: 'func main() { catalog.Open() }',
      lineNumber: 3,
      column: 23,
      symbolName: 'Open'
    }
    const host: DefinitionSearchHost = {
      searchFiles: async () => ({
        files: paths.map((relativePath) => ({
          relativePath,
          filePath: `/repo/${relativePath}`,
          matches: []
        })),
        totalMatches: 2,
        truncated: false
      }),
      pathsExist: async (ps) => ps.map((p) => p in files),
      readFile: async (p) => (files[p] ? { content: files[p] } : null)
    }
    expect(await resolveSymbolDefinitions(request, host)).toMatchObject([
      { relativePath: 'catalog/v2/client.go' }
    ])
    clearDefinitionResolutionCache()
    files['/repo/catalog/go.mod'] = 'module example.org/shop/catalog/v2'
    expect(
      (await resolveSymbolDefinitions(request, host)).map((t) => t.relativePath).sort()
    ).toEqual(paths)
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

    // PHP keywords (`use`, `function`, `const`, `as`, `require_once`, `__DIR__`) are case-insensitive.
    const mixedCaseUse = `<?php\nUSE App\\Services\\PaymentService AS Pay;\n`
    const singleMixedCase = await findPhpLocalSymbolImport(
      '/repo',
      'src/app.php',
      mixedCaseUse,
      mixedCaseUse,
      'Pay',
      host.readFile
    )
    expect(singleMixedCase?.importedName).toBe('PaymentService')
    expect(singleMixedCase?.candidates).toContain('src/Services/PaymentService.php')

    const mixedCaseGroupUse = `<?php\nUse App\\Services\\{PaymentService AS GroupPay};\n`
    const groupMixedCase = await findPhpLocalSymbolImport(
      '/repo',
      'src/app.php',
      mixedCaseGroupUse,
      mixedCaseGroupUse,
      'GroupPay',
      host.readFile
    )
    expect(groupMixedCase?.importedName).toBe('PaymentService')
    expect(groupMixedCase?.candidates).toContain('src/Services/PaymentService.php')

    const mixedCaseRequire = await findPhpLocalSymbolImport(
      '/repo',
      'src/app.php',
      `<?php REQUIRE_ONCE __dir__ . '/helpers.php';`,
      '',
      'fn',
      host.readFile
    )
    expect(mixedCaseRequire?.candidates).toEqual(['src/helpers.php'])
  })

  it('resolves Rust root-level grouped use trees and use statements with comments', () => {
    const resolve = (source: string, symbolName: string) =>
      findRustLocalSymbolImport(source, 'src/api/mod.rs', symbolName)
    const rootGroup = `mod net;
use {
    crate::billing::{charge, refund as issue_refund},
    net::{self as net_mod, Conn},
    std::io::{self, Read},
    super::auth::verify,
};`
    expect(resolve(rootGroup, 'issue_refund')).toMatchObject({
      importedName: 'refund',
      candidates: expect.arrayContaining(['src/billing.rs'])
    })
    expect(resolve(rootGroup, 'verify')?.candidates).toContain('src/auth.rs')
    expect(resolve(rootGroup, 'Conn')?.candidates).toContain('src/api/net.rs')
    expect(resolve(rootGroup, 'net_mod')).toMatchObject({
      isModuleTarget: true,
      candidates: expect.arrayContaining(['src/api/net.rs'])
    })
    // An external crate must not match a local `src/io.rs`.
    expect(resolve(rootGroup, 'Read')).toBeNull()

    const semicolonInComment = 'use crate::billing::{\n  charge, // legacy; remove\n  refund,\n};'
    expect(resolve(semicolonInComment, 'refund')?.candidates).toContain('src/billing.rs')
    expect(resolve('use crate::billing::refund /* primary */;', 'refund')?.candidates).toContain(
      'src/billing.rs'
    )
    const commentMarkerInRawString = 'note!(r#"quote " /* refund"#);\nuse crate::billing::refund;'
    expect(resolve(commentMarkerInRawString, 'refund')?.candidates).toContain('src/billing.rs')
    const emojiCharLiteral = `m!(['😀','"'], "/*", refund);\nuse crate::billing::refund;`
    expect(resolve(emojiCharLiteral, 'refund')?.candidates).toContain('src/billing.rs')

    const moduleAndItemAlias = 'mod net;\nuse {net as entry, crate::billing::refund as entry};'
    expect(resolve(moduleAndItemAlias, 'entry')).toMatchObject({
      importedName: 'refund',
      candidates: expect.arrayContaining(['src/billing.rs'])
    })
  })
})
