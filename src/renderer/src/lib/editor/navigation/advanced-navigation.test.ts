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
  it('resolves TS and Python namespace members without an in-scope same-file definition', async () => {
    const files: Record<string, string> = {
      '/repo/src/store.ts': '/** Opens a handle. */\nexport function open(id: string): void {}\n',
      '/repo/src/other.ts': 'export function open(): void {}\nexport function close(): void {}\n',
      '/repo/app/__init__.py': '',
      '/repo/app/utils.py': 'def run():\n    """Runs the job."""\n    pass\n'
    }
    const searchFiles = vi.fn(async () => ({ files: [], totalMatches: 0, truncated: false }))
    const host: DefinitionSearchHost = {
      searchFiles,
      readFile: async (p) => (p in files ? { content: files[p] } : null),
      pathsExist: async (paths) => paths.map((p) => p in files),
      listDir: async (dir) =>
        dir === '/repo/app' ? [{ name: 'utils.py', isDirectory: false }] : []
    }
    const probe = async (rel: string, sourceText: string, sym = 'open', line?: number) => {
      const lines = sourceText.split('\n')
      const lineNumber = line ?? lines.length
      const lineText = lines[lineNumber - 1]
      const req = {
        worktreePath: '/repo',
        filePath: `/repo/${rel}`,
        relativePath: rel,
        languageId: rel.endsWith('.py') ? 'python' : 'typescript',
        sourceText,
        lineText,
        lineNumber,
        column: lineText.lastIndexOf(sym) + 1,
        symbolName: sym,
        disableWorkspaceSearch: sym === 'close'
      }
      const hover = await resolveSymbolHoverPreview(req, host, () => req.languageId)
      const defs = await resolveSymbolDefinitions(req, host)
      return [
        hover?.locationLabel ?? null,
        hover?.docComment ?? null,
        defs.map((t) => `${t.relativePath}:${t.line}`)
      ]
    }
    const ns = "import * as store from './store'"
    const other = "import { open } from './other'"
    const hit = ['src/store.ts:2', 'Opens a handle.', ['src/store.ts:2']]
    expect(await probe('src/a.ts', `${ns}\n${other}\nstore.open('1')`)).toEqual(hit)
    expect(
      await probe('src/b.ts', `${ns}\nfunction f() {\n  const open = 1\n}\nstore.\n  open('1')`)
    ).toEqual(hit)
    expect(await probe('src/c.ts', `${ns}; store.open('1')\n${other}`, 'open', 1)).toEqual(hit)
    expect(await probe('main.py', 'from app import utils\nutils.run()', 'run')).toEqual([
      'app/utils.py:1',
      'Runs the job.',
      ['app/utils.py:1']
    ])
    expect(searchFiles).not.toHaveBeenCalled()
    expect(
      await probe('src/d.ts', `${ns}\nimport { close } from './other'\nstore.close()`, 'close')
    ).toEqual([null, null, []])
  })
})

describe('Rust, PHP (PSR-4), and Go same-package direct resolution', () => {
  beforeEach(() => {
    clearDefinitionResolutionCache()
    clearComposerPsr4Cache()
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
