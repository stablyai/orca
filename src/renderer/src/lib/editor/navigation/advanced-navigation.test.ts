import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearComposerPsr4Cache,
  findPhpLocalSymbolImport,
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

  it('resolves Rust root-level grouped use trees and use statements with comments', async () => {
    const files: Record<string, string> = {
      '/repo/src/billing.rs': [
        'pub fn charge() {}',
        '',
        '/// Issues a refund.',
        'pub fn refund() {}',
        ''
      ].join('\n'),
      '/repo/src/auth.rs': ['/// Verifies a session.', 'pub fn verify() {}', ''].join('\n'),
      '/repo/src/api/net.rs': ['pub struct Conn;', ''].join('\n'),
      '/repo/src/io.rs': ['pub trait Read {}', ''].join('\n'),
      '/repo/src/other.rs': [
        'pub fn refund() {}',
        'pub fn verify() {}',
        'pub struct Conn;',
        ''
      ].join('\n')
    }
    const searchFiles = vi.fn(async () => ({
      files: [{ filePath: '/repo/src/other.rs', relativePath: 'src/other.rs', matches: [] }],
      totalMatches: 1,
      truncated: false
    }))
    const host: DefinitionSearchHost = {
      searchFiles,
      readFile: async (p) => (p in files ? { content: files[p] } : null),
      pathsExist: async (paths) => paths.map((p) => p in files),
      listDir: async (dirPath) =>
        Object.keys(files)
          .filter((p) => p.slice(0, p.lastIndexOf('/')) === dirPath)
          .map((p) => ({ name: p.slice(p.lastIndexOf('/') + 1), isDirectory: false }))
    }

    const resolveCase = async (relativePath: string, sourceText: string, symbolName: string) => {
      const lines = sourceText.split('\n')
      const lineNumber = lines.length
      const lineText = lines[lineNumber - 1]
      const request = {
        worktreePath: '/repo',
        filePath: `/repo/${relativePath}`,
        relativePath,
        languageId: 'rust',
        sourceText,
        lineText,
        lineNumber,
        column: lineText.indexOf(symbolName) + 1,
        symbolName
      }
      const defs = await resolveSymbolDefinitions(request, host)
      const hover = await resolveSymbolHoverPreview(request, host, () => 'rust')
      return {
        defs: defs.map((d) => `${d.relativePath}:${d.line}`),
        hover: hover?.locationLabel ?? null
      }
    }

    // 1. Root-level grouped `use { ... };` (rustfmt `imports_granularity = "One"`).
    const rootGroupPrefix = [
      'mod net;',
      'use {',
      '    crate::billing::{charge, refund as issue_refund},',
      '    net::{self as net_mod, Conn},',
      '    std::io::{self, Read},',
      '    super::auth::verify,',
      '};'
    ]
    expect(
      await resolveCase(
        'src/api/mod.rs',
        [...rootGroupPrefix, 'fn run() { issue_refund(); }'].join('\n'),
        'issue_refund'
      )
    ).toEqual({
      defs: ['src/billing.rs:4'],
      hover: 'src/billing.rs:4'
    })
    expect(
      await resolveCase(
        'src/api/mod.rs',
        [...rootGroupPrefix, 'fn run() { verify(); }'].join('\n'),
        'verify'
      )
    ).toEqual({
      defs: ['src/auth.rs:2'],
      hover: 'src/auth.rs:2'
    })
    expect(
      await resolveCase(
        'src/api/mod.rs',
        [...rootGroupPrefix, 'fn run(_: Conn) {}'].join('\n'),
        'Conn'
      )
    ).toEqual({
      defs: ['src/api/net.rs:1'],
      hover: 'src/api/net.rs:1'
    })
    const netModuleDefs = await resolveSymbolDefinitions(
      {
        worktreePath: '/repo',
        filePath: '/repo/src/api/mod.rs',
        relativePath: 'src/api/mod.rs',
        languageId: 'rust',
        sourceText: [...rootGroupPrefix, 'fn run() { let _ = net_mod::Conn; }'].join('\n'),
        lineText: 'fn run() { let _ = net_mod::Conn; }',
        lineNumber: rootGroupPrefix.length + 1,
        column: 'fn run() { let _ = net_mod::Conn; }'.indexOf('net_mod') + 1,
        symbolName: 'net_mod'
      },
      host
    )
    expect(netModuleDefs.map((d) => `${d.relativePath}:${d.line}`)).toEqual(['src/api/net.rs:1'])

    // External crate `std::io::{self, Read}` inside `use { ... };` must not match local `src/io.rs`.
    expect(
      await resolveSymbolDefinitions(
        {
          worktreePath: '/repo',
          filePath: '/repo/src/api/mod.rs',
          relativePath: 'src/api/mod.rs',
          languageId: 'rust',
          sourceText: [...rootGroupPrefix, 'fn run<T: Read>() {}'].join('\n'),
          lineText: 'fn run<T: Read>() {}',
          lineNumber: rootGroupPrefix.length + 1,
          column: 'fn run<T: Read>() {}'.indexOf('Read') + 1,
          symbolName: 'Read',
          disableWorkspaceSearch: true
        },
        host
      )
    ).toEqual([])

    // 2. Semicolon inside comment in grouped `use` and inline comment outside `{ ... }`.
    const semicolonComment = [
      'use crate::billing::{',
      '    charge, // legacy; remove after v2',
      '    refund,',
      '};',
      'fn run() { refund(); }'
    ].join('\n')
    expect(await resolveCase('src/semicolon.rs', semicolonComment, 'refund')).toEqual({
      defs: ['src/billing.rs:4'],
      hover: 'src/billing.rs:4'
    })

    const inlineComment = [
      'use crate::billing::refund /* primary */;',
      'fn run() { refund(); }'
    ].join('\n')
    expect(await resolveCase('src/inline.rs', inlineComment, 'refund')).toEqual({
      defs: ['src/billing.rs:4'],
      hover: 'src/billing.rs:4'
    })

    // 3. Raw strings containing quotes and `/*` must not swallow following `use` statements.
    const rawStringMacro = [
      'note!(r#"quote " /* refund"#);',
      'use crate::billing::refund;',
      'fn run() { refund(); }'
    ].join('\n')
    expect(await resolveCase('src/raw_str.rs', rawStringMacro, 'refund')).toEqual({
      defs: ['src/billing.rs:4'],
      hover: 'src/billing.rs:4'
    })

    // 4. Bare-module alias in a grouped `use` yields to a same-named item import in the same group.
    const sameAliasGroup = [
      'mod net;',
      'use {net as entry, crate::billing::refund as entry};',
      'fn run() { entry(); }'
    ].join('\n')
    expect(await resolveCase('src/api/mod.rs', sameAliasGroup, 'entry')).toEqual({
      defs: ['src/billing.rs:4'],
      hover: 'src/billing.rs:4'
    })

    expect(searchFiles).not.toHaveBeenCalled()
  })
})
