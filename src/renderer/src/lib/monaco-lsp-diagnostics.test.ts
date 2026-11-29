// @vitest-environment happy-dom
import * as monaco from 'monaco-editor/esm/vs/editor/editor.api.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LspDiagnosticsEvent, LspDocumentContext } from '../../../shared/lsp-types'

function installLspApi() {
  let diagnosticsListener: ((event: LspDiagnosticsEvent) => void) | null = null
  const lsp = {
    getStatus: vi.fn(async (args: { languageId: string }) => ({
      state: 'available' as const,
      languageId: args.languageId
    })),
    openDocument: vi.fn(async (args: LspDocumentContext) => ({
      state: 'available' as const,
      languageId: args.languageId
    })),
    changeDocument: vi.fn(async () => undefined),
    closeDocument: vi.fn(async () => undefined),
    completion: vi.fn(async () => null),
    hover: vi.fn(async () => null),
    definition: vi.fn(async () => []),
    references: vi.fn(async () => []),
    getStats: vi.fn(async () => ({ activeSessions: 0, sessions: [] })),
    onDiagnostics: vi.fn((callback: (event: LspDiagnosticsEvent) => void) => {
      diagnosticsListener = callback
      return () => {
        diagnosticsListener = null
      }
    })
  }
  Object.defineProperty(window, 'api', {
    value: { lsp },
    configurable: true
  })
  return {
    lsp,
    emitDiagnostics: (event: LspDiagnosticsEvent) => {
      diagnosticsListener?.(event)
    }
  }
}

afterEach(() => {
  for (const model of monaco.editor.getModels()) {
    model.dispose()
  }
  vi.restoreAllMocks()
  Reflect.deleteProperty(window, 'api')
})

describe('monaco-lsp Windows path matching', () => {
  it('applies Windows backslash diagnostics to tabs opened with forward slashes and differing drive case', async () => {
    vi.resetModules()
    const { emitDiagnostics } = installLspApi()
    const { registerLspDiagnostics } = await import('./monaco-lsp-diagnostics')
    const { LSP_MARKER_OWNER, registerLspDocumentEntry } = await import('./monaco-lsp-documents')

    const modelUri = 'file:///c%3A/repo/app/Main.java'
    const model = monaco.editor.createModel('class Main {}', 'java', monaco.Uri.parse(modelUri))
    registerLspDiagnostics(monaco)
    const dispose = registerLspDocumentEntry(monaco, {
      modelUri,
      worktreeId: 'repo::C:/repo',
      worktreePath: 'C:/repo',
      filePath: 'c:/repo/app/Main.java',
      languageId: 'java',
      content: 'class Main {}'
    })

    emitDiagnostics({
      worktreePath: 'c:\\repo',
      filePath: 'C:\\repo\\app\\Main.java',
      languageId: 'java',
      diagnostics: [
        {
          range: { start: { line: 0, character: 0 }, end: { line: 0, character: 5 } },
          severity: 1,
          source: 'Java',
          message: 'Type mismatch'
        }
      ]
    })

    const markers = monaco.editor.getModelMarkers({ owner: LSP_MARKER_OWNER, resource: model.uri })
    expect(markers).toHaveLength(1)
    expect(markers[0].message).toBe('Type mismatch')

    // POSIX paths stay byte-exact and must not match across slash styles.
    const posixUri = 'file:///repo/a/Main.java'
    const posixModel = monaco.editor.createModel(
      'class Main {}',
      'java',
      monaco.Uri.parse(posixUri)
    )
    const disposePosix = registerLspDocumentEntry(monaco, {
      modelUri: posixUri,
      worktreeId: 'repo::/repo',
      worktreePath: '/repo',
      filePath: '/repo/a/Main.java',
      languageId: 'java',
      content: 'class Main {}'
    })

    emitDiagnostics({
      worktreePath: '/repo',
      filePath: '/repo/a\\Main.java',
      languageId: 'java',
      diagnostics: [
        {
          range: { start: { line: 0, character: 0 }, end: { line: 0, character: 5 } },
          severity: 1,
          message: 'wrong file'
        }
      ]
    })

    expect(
      monaco.editor.getModelMarkers({ owner: LSP_MARKER_OWNER, resource: posixModel.uri })
    ).toEqual([])

    dispose()
    disposePosix()
  })
})
