import * as monaco from 'monaco-editor/esm/vs/editor/editor.api.js'
import { vi } from 'vitest'
import type {
  LspCompletionResult,
  LspDiagnosticsEvent,
  LspDocumentChange,
  LspDocumentContext,
  LspDocumentIdentity,
  LspHover,
  LspLocation,
  LspReferenceRequestContext,
  LspRequestContext,
  LspServerStatus,
  LspStartupFailureEvent
} from '../../../shared/lsp-types'

export function deferred<T>(): {
  promise: Promise<T>
  resolve: (value: T) => void
} {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise
  })
  return { promise, resolve }
}

export function cancellationToken(cancelled: boolean): monaco.CancellationToken {
  return {
    isCancellationRequested: cancelled,
    onCancellationRequested: () => ({ dispose: () => {} })
  }
}

export function completionContext(): monaco.languages.CompletionContext {
  return { triggerKind: monaco.languages.CompletionTriggerKind.Invoke }
}

export function installWindowApi(lsp: unknown): void {
  Object.defineProperty(window, 'api', {
    value: {
      lsp,
      fs: { readFile: vi.fn(async () => ({ content: 'fun caller() {}', isBinary: false })) }
    },
    configurable: true
  })
}

export function createLspApi(
  overrides: Partial<{
    getStatus: (args: LspDocumentIdentity) => Promise<LspServerStatus>
    retryServer: (args: LspDocumentIdentity) => Promise<void>
    openDocument: (args: LspDocumentContext) => Promise<LspServerStatus>
    changeDocument: (args: LspDocumentChange) => Promise<void>
    closeDocument: (args: Omit<LspDocumentChange, 'content'>) => Promise<void>
    completion: (args: LspRequestContext) => Promise<LspCompletionResult | null>
    hover: (args: LspRequestContext) => Promise<LspHover | null>
    references: (args: LspReferenceRequestContext) => Promise<LspLocation[]>
    definition: (args: LspRequestContext) => Promise<LspLocation[]>
    getStats: () => Promise<{ activeSessions: number; sessions: Record<string, unknown>[] }>
    onDiagnostics: (callback: (event: LspDiagnosticsEvent) => void) => () => void
    onStartupFailure: (callback: (event: LspStartupFailureEvent) => void) => () => void
  }> = {}
) {
  const api = {
    getStatus: vi.fn(async (args: LspDocumentIdentity) => ({
      state: 'available' as const,
      languageId: args.languageId
    })),
    retryServer: vi.fn(async () => undefined),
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
    onDiagnostics: vi.fn((_callback: (event: LspDiagnosticsEvent) => void) => () => {}),
    onStartupFailure: vi.fn((_callback: (event: LspStartupFailureEvent) => void) => () => {})
  }
  return { ...api, ...overrides }
}

export function setupMonacoHarness(
  modelUri = 'file:///tmp/project/main.c',
  content = 'struct Foo foo;',
  languageId = 'c'
) {
  const completionProviders = new Map<string, monaco.languages.CompletionItemProvider>()
  const referenceProviders = new Map<string, monaco.languages.ReferenceProvider>()
  const definitionProviders = new Map<string, monaco.languages.DefinitionProvider>()

  vi.spyOn(monaco.languages, 'registerCompletionItemProvider').mockImplementation(
    (language, provider) => {
      if (typeof language === 'string') {
        completionProviders.set(language, provider)
      }
      return { dispose: vi.fn() }
    }
  )
  vi.spyOn(monaco.languages, 'registerHoverProvider').mockImplementation(() => ({
    dispose: vi.fn()
  }))
  vi.spyOn(monaco.languages, 'registerReferenceProvider').mockImplementation(
    (language, provider) => {
      if (typeof language === 'string') {
        referenceProviders.set(language, provider)
      }
      return { dispose: vi.fn() }
    }
  )
  vi.spyOn(monaco.languages, 'registerDefinitionProvider').mockImplementation(
    (language, provider) => {
      if (typeof language === 'string') {
        definitionProviders.set(language, provider)
      }
      return { dispose: vi.fn() }
    }
  )
  vi.spyOn(monaco.editor, 'registerEditorOpener').mockImplementation(() => ({
    dispose: vi.fn()
  }))
  const setModelMarkers = vi.spyOn(monaco.editor, 'setModelMarkers')

  const addModel = (
    uri: string,
    modelContent = content,
    modelLanguage = languageId
  ): monaco.editor.ITextModel =>
    monaco.editor.createModel(modelContent, modelLanguage, monaco.Uri.parse(uri))

  const model = addModel(modelUri, content, languageId)
  return {
    model,
    completionProviders,
    definitionProviders,
    referenceProviders,
    setModelMarkers,
    addModel
  }
}

export function documentArgs(
  content = 'struct Foo foo;',
  overrides: Partial<LspDocumentContext & { modelUri: string }> = {}
): LspDocumentContext & { modelUri: string } {
  return {
    modelUri: 'file:///tmp/project/main.c',
    worktreeId: 'repo::/tmp/project',
    worktreePath: '/tmp/project',
    filePath: '/tmp/project/main.c',
    languageId: 'c',
    content,
    ...overrides
  }
}
