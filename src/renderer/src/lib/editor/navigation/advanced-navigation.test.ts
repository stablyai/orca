import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import {
  openInWindowShowingTab,
  revealInWindowShowingFile
} from '@/store/slices/editor/opening/open-in-window-showing-file'
import type { EditorSlice } from '@/store/slices/editor/types/editor-slice'
import {
  clearComposerPsr4Cache,
  findPhpLocalSymbolImport,
  findRustLocalSymbolImport,
  parseComposerPsr4Json
} from './language-import-resolvers'
import {
  clearPendingNavigationRestore,
  navigateEditorHistory
} from './monaco-navigation-history-controller'
import {
  editorNavigationHistory as history,
  type EditorNavigationLocation
} from './navigation-history'
import {
  clearDefinitionResolutionCache,
  resolveSymbolDefinitions,
  type DefinitionSearchHost
} from './symbol-definition-resolver'
import { resolveSymbolHoverPreview } from './symbol-hover-resolver'
import { clearTsconfigPathsCache } from './tsconfig-paths-resolver'

const openFile = vi.fn<EditorSlice['openFile']>(() => 'b')
const store: Pick<
  EditorSlice,
  'openFiles' | 'openFile' | 'editorViewMode' | 'pendingEditorReveal' | 'setPendingEditorReveal'
> = {
  openFiles: [],
  editorViewMode: {},
  openFile,
  pendingEditorReveal: null,
  setPendingEditorReveal(reveal) {
    store.pendingEditorReveal = reveal
    if (reveal) {
      revealInWindowShowingFile(useAppStore.getState, reveal)
    }
  }
}
vi.mock('@/store/index', () => ({ useAppStore: { getState: () => store } }))
vi.mock('@/lib/workspace/ownership/window-ownership-host', () => ({ windowHostId: () => null }))
vi.mock('@/runtime/workspace-layout/frames/layout-frame-source-holds', () => ({
  isShownInAnotherWindow: () => true
}))

describe('closed diff history', () => {
  const editor: Parameters<typeof navigateEditorHistory>[1] = {
    getPosition: () => null,
    setPosition: vi.fn(),
    revealPositionInCenterIfOutsideViewport: vi.fn(),
    focus: vi.fn()
  }
  const a: EditorNavigationLocation = {
    worktreeId: 'wt',
    filePath: '/a.ts',
    relativePath: 'a.ts',
    runtimeEnvironmentId: null,
    line: 1,
    column: 1,
    mode: 'edit'
  }
  const b = { ...a, filePath: '/b.ts', relativePath: 'b.ts', line: 8, column: 4 }
  const diff: EditorNavigationLocation = { ...b, mode: 'diff', diffSide: 'original' }
  const c = { ...a, filePath: '/c.ts', relativePath: 'c.ts' }

  beforeEach(() => {
    vi.stubGlobal('window', globalThis)
    store.openFiles = [{ ...b, id: 'b', mode: 'edit', language: 'typescript', isDirty: false }]
    history.record(a)
  })

  afterEach(() => {
    clearPendingNavigationRestore()
    vi.unstubAllGlobals()
    history.clear('wt')
    store.pendingEditorReveal = null
  })

  it('steps past the reopened source on Back and keeps both Forward destinations', () => {
    history.record(diff)
    history.record(c)
    navigateEditorHistory('back', editor, c)
    expect(store.pendingEditorReveal).toMatchObject({ filePath: '/b.ts', line: 8, column: 4 })
    // A file shown in two groups must be revealed in both; canApply limits it to the first.
    expect(store.pendingEditorReveal?.canApply).toBeUndefined()
    store.pendingEditorReveal?.onApplied?.()
    expect(history.back('wt', b)).toEqual(a)
    expect(history.forward('wt', a)).toEqual(b)
    expect(history.forward('wt', b)).toEqual(c)
  })

  it('forwards the closed diff position to the window already showing the source', () => {
    const messages: unknown[] = []
    vi.stubGlobal(
      'BroadcastChannel',
      class {
        postMessage(message: unknown) {
          messages.push(structuredClone(message))
        }
      }
    )
    store.openFiles = []
    openFile.mockImplementationOnce((file, options) => {
      openInWindowShowingTab('elsewhere', 'wt', 'other-tab', {
        action: 'openFile',
        args: [file, options]
      })
      return options?.requireShownForResult ? Promise.resolve(undefined) : 'elsewhere'
    })
    history.record(diff)
    history.record(c)
    navigateEditorHistory('back', editor, c)
    expect(messages).toMatchObject([
      { kind: 'open', tabId: 'other-tab' },
      { kind: 'reveal', tabId: 'other-tab', reveal: { fileId: 'elsewhere', line: 8, column: 4 } }
    ])
  })

  it('drops the pending source reveal when a second Back restores the same file', () => {
    history.record(b)
    history.record({ ...diff, line: 40 })
    history.record(c)
    navigateEditorHistory('back', editor, c)
    expect(store.pendingEditorReveal).toMatchObject({ filePath: '/b.ts', line: 40 })
    navigateEditorHistory('back', editor, b)
    expect(editor.setPosition).toHaveBeenLastCalledWith({ lineNumber: 8, column: 4 })
    expect(store.pendingEditorReveal).toBeNull()
  })

  it('remembers the opened macOS path alias and steps past it on Back', async () => {
    const source = { ...b, filePath: '/README.ts', relativePath: 'README.ts' }
    history.record({ ...diff, filePath: '/Readme.ts', relativePath: 'Readme.ts' })
    history.record(c)
    const opened = Promise.withResolvers<string>()
    openFile.mockReturnValueOnce(opened.promise)
    navigateEditorHistory('back', editor, c)
    store.openFiles.push({
      ...source,
      id: 'readme',
      mode: 'edit',
      language: 'typescript',
      isDirty: false
    })
    opened.resolve('readme')
    await opened.promise
    expect(store.pendingEditorReveal).toMatchObject({ filePath: '/README.ts', line: 8, column: 4 })
    store.pendingEditorReveal?.onApplied?.()
    expect(history.forward('wt')).toEqual(c)
    expect(history.back('wt')).toEqual(source)
    expect(history.back('wt', source)).toEqual(a)
  })

  it('ignores a late source open after moving to another position in the same diff', async () => {
    const opened = Promise.withResolvers<string>()
    openFile.mockReturnValueOnce(opened.promise)
    history.record(diff)
    history.record({ ...diff, line: 40 })
    history.record(c)
    navigateEditorHistory('back', editor, c)
    expect(history.back('wt')).toEqual(diff)
    opened.resolve('b')
    await opened.promise
    expect(store.pendingEditorReveal).toBeNull()
    expect(history.back('wt', diff)).toEqual(a)
  })
})

describe('Multi-hop barrel re-exports (F12 + Hover)', () => {
  beforeEach(() => {
    clearDefinitionResolutionCache()
    clearTsconfigPathsCache()
  })

  it('follows compact imports through a star re-export for definition and hover', async () => {
    const files: Record<string, string> = {
      '/repo/src/index.ts': "export*from'./format'",
      '/repo/src/format.ts':
        '// shared utility\nexport function format(input: string) { return input }'
    }
    const host: DefinitionSearchHost = {
      searchFiles: async () => ({ files: [], totalMatches: 0, truncated: false }),
      readFile: async (path) => (files[path] ? { content: files[path] } : null),
      pathsExist: async (paths) => paths.map((path) => path in files)
    }
    const request = {
      worktreePath: '/repo',
      filePath: '/repo/src/app.ts',
      relativePath: 'src/app.ts',
      languageId: 'typescript',
      sourceText: "import{format as show}from'./index'\nshow('ok')",
      lineText: "show('ok')",
      lineNumber: 2,
      column: 2,
      symbolName: 'show'
    }
    const definitions = await resolveSymbolDefinitions(request, host)
    expect(definitions.map((target) => `${target.relativePath}:${target.line}`)).toEqual([
      'src/format.ts:2'
    ])
    const hover = await resolveSymbolHoverPreview(request, host, () => 'typescript')
    expect(hover?.signature).toContain('function format(')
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

    // Rust identifiers may be non-ASCII in module, item, and alias positions.
    const nonAscii = 'mod 网络;\nuse 网络::{连接 as conn, 计数};\nuse crate::计费::退款 as 退回;'
    expect(resolve(nonAscii, 'conn')).toMatchObject({
      importedName: '连接',
      candidates: expect.arrayContaining(['src/api/网络.rs'])
    })
    expect(resolve(nonAscii, '计数')?.candidates).toContain('src/api/网络.rs')
    expect(resolve(nonAscii, '退回')).toMatchObject({
      importedName: '退款',
      candidates: expect.arrayContaining(['src/计费.rs'])
    })
    expect(resolve(nonAscii, '网络')).toMatchObject({
      isModuleTarget: true,
      candidates: expect.arrayContaining(['src/api/网络.rs'])
    })
  })
})
