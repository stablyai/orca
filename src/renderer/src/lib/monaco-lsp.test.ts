// @vitest-environment happy-dom
import * as monaco from 'monaco-editor/esm/vs/editor/editor.api.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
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

function deferred<T>(): {
  promise: Promise<T>
  resolve: (value: T) => void
} {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise
  })
  return { promise, resolve }
}

function cancellationToken(cancelled: boolean): monaco.CancellationToken {
  return {
    isCancellationRequested: cancelled,
    onCancellationRequested: () => ({ dispose: () => {} })
  }
}

function completionContext(): monaco.languages.CompletionContext {
  return { triggerKind: monaco.languages.CompletionTriggerKind.Invoke }
}

function installWindowApi(lsp: unknown): void {
  Object.defineProperty(window, 'api', {
    value: {
      lsp,
      fs: { readFile: vi.fn(async () => ({ content: 'fun caller() {}', isBinary: false })) }
    },
    configurable: true
  })
}

function createLspApi(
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

function setupMonacoHarness(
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

function documentArgs(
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

afterEach(() => {
  vi.useRealTimers()
  for (const model of monaco.editor.getModels()) {
    model.dispose()
  }
  vi.restoreAllMocks()
  Reflect.deleteProperty(window, 'api')
})

describe('monaco-lsp', () => {
  it('keeps the LSP document open while split panes share the same Monaco model', async () => {
    vi.resetModules()
    const api = createLspApi()
    installWindowApi(api)
    setupMonacoHarness()
    const { registerMonacoLspDocument } = await import('./monaco-lsp')

    const disposeFirst = registerMonacoLspDocument(monaco, documentArgs())
    await vi.waitFor(() => expect(api.openDocument).toHaveBeenCalledTimes(1))
    const disposeSecond = registerMonacoLspDocument(monaco, documentArgs())

    disposeSecond()
    expect(api.closeDocument).not.toHaveBeenCalled()

    disposeFirst()
    await vi.waitFor(() => expect(api.closeDocument).toHaveBeenCalledTimes(1))
  })

  it('does not register external providers for Monaco-owned TypeScript languages', async () => {
    vi.resetModules()
    const api = createLspApi()
    installWindowApi(api)
    const { completionProviders } = setupMonacoHarness()
    const { ensureMonacoLspProviders } = await import('./monaco-lsp')

    ensureMonacoLspProviders(monaco)

    expect(completionProviders.has('typescript')).toBe(false)
    expect(completionProviders.has('javascript')).toBe(false)
  })

  it('does not start external LSP sessions for Monaco-owned TypeScript languages', async () => {
    vi.resetModules()
    const api = createLspApi()
    installWindowApi(api)
    setupMonacoHarness('file:///tmp/project/main.ts', 'const x = 1', 'typescript')
    const { registerMonacoLspDocument } = await import('./monaco-lsp')

    const dispose = registerMonacoLspDocument(
      monaco,
      documentArgs('const x = 1', {
        modelUri: 'file:///tmp/project/main.ts',
        filePath: '/tmp/project/main.ts',
        languageId: 'typescript'
      })
    )

    expect(api.getStatus).not.toHaveBeenCalled()
    expect(api.openDocument).not.toHaveBeenCalled()
    dispose()
  })

  it('checks LSP status without sending full document content', async () => {
    vi.resetModules()
    const api = createLspApi()
    installWindowApi(api)
    setupMonacoHarness()
    const { registerMonacoLspDocument } = await import('./monaco-lsp')

    const dispose = registerMonacoLspDocument(monaco, documentArgs('large content'))
    await vi.waitFor(() => expect(api.getStatus).toHaveBeenCalledTimes(1))

    expect(api.getStatus).toHaveBeenCalledWith(
      expect.not.objectContaining({ content: 'large content' })
    )
    dispose()
  })

  it('closes a document that finishes opening after its editor unmounts', async () => {
    vi.resetModules()
    const openDeferred = deferred<LspServerStatus>()
    const api = createLspApi({
      openDocument: vi.fn((args: LspDocumentContext) => {
        return openDeferred.promise.then(() => ({
          state: 'available' as const,
          languageId: args.languageId
        }))
      })
    })
    installWindowApi(api)
    setupMonacoHarness()
    const { registerMonacoLspDocument } = await import('./monaco-lsp')

    const dispose = registerMonacoLspDocument(monaco, documentArgs())
    await vi.waitFor(() => expect(api.openDocument).toHaveBeenCalledTimes(1))

    dispose()
    expect(api.closeDocument).not.toHaveBeenCalled()
    openDeferred.resolve({ state: 'available', languageId: 'c' })

    await vi.waitFor(() => expect(api.closeDocument).toHaveBeenCalledTimes(1))
  })

  it('flushes edits that arrive while the initial open is still pending', async () => {
    vi.resetModules()
    const openDeferred = deferred<LspServerStatus>()
    const api = createLspApi({
      openDocument: vi.fn((args: LspDocumentContext) => {
        return openDeferred.promise.then(() => ({
          state: 'available' as const,
          languageId: args.languageId
        }))
      })
    })
    installWindowApi(api)
    const { model } = setupMonacoHarness()
    const { registerMonacoLspDocument, updateMonacoLspDocumentContent } =
      await import('./monaco-lsp')

    const dispose = registerMonacoLspDocument(monaco, documentArgs('before'))
    await vi.waitFor(() => expect(api.openDocument).toHaveBeenCalledTimes(1))

    updateMonacoLspDocumentContent(model.uri.toString(), 'after')
    openDeferred.resolve({ state: 'available', languageId: 'c' })

    await vi.waitFor(() =>
      expect(api.changeDocument).toHaveBeenCalledWith(expect.objectContaining({ content: 'after' }))
    )
    expect(api.openDocument).toHaveBeenCalledWith(expect.objectContaining({ content: 'before' }))

    dispose()
  })

  it('serializes document changes so older IPC writes cannot overtake newer text', async () => {
    vi.resetModules()
    const firstChange = deferred<void>()
    const sentContents: string[] = []
    const api = createLspApi({
      changeDocument: vi.fn((args: LspDocumentChange) => {
        sentContents.push(args.content)
        return sentContents.length === 1 ? firstChange.promise : Promise.resolve()
      })
    })
    installWindowApi(api)
    const { model } = setupMonacoHarness()
    const { registerMonacoLspDocument, updateMonacoLspDocumentContent } =
      await import('./monaco-lsp')

    const dispose = registerMonacoLspDocument(monaco, documentArgs('initial'))
    await vi.waitFor(() => expect(api.openDocument).toHaveBeenCalledTimes(1))
    vi.useFakeTimers()

    updateMonacoLspDocumentContent(model.uri.toString(), 'first')
    await vi.advanceTimersByTimeAsync(251)
    expect(api.changeDocument).toHaveBeenCalledTimes(1)

    updateMonacoLspDocumentContent(model.uri.toString(), 'second')
    await vi.advanceTimersByTimeAsync(251)
    expect(api.changeDocument).toHaveBeenCalledTimes(1)

    firstChange.resolve(undefined)
    await vi.advanceTimersByTimeAsync(0)

    expect(api.changeDocument).toHaveBeenCalledTimes(2)
    expect(sentContents).toEqual(['first', 'second'])

    dispose()
  })

  it('waits for an in-flight document change before closing on unmount', async () => {
    vi.resetModules()
    const change = deferred<void>()
    const api = createLspApi({
      changeDocument: vi.fn(() => change.promise)
    })
    installWindowApi(api)
    const { model } = setupMonacoHarness()
    const { registerMonacoLspDocument, updateMonacoLspDocumentContent } =
      await import('./monaco-lsp')

    const dispose = registerMonacoLspDocument(monaco, documentArgs('initial'))
    await vi.waitFor(() => expect(api.openDocument).toHaveBeenCalledTimes(1))
    vi.useFakeTimers()

    updateMonacoLspDocumentContent(model.uri.toString(), 'edited')
    await vi.advanceTimersByTimeAsync(251)
    expect(api.changeDocument).toHaveBeenCalledTimes(1)

    dispose()
    await vi.advanceTimersByTimeAsync(0)
    expect(api.closeDocument).not.toHaveBeenCalled()

    change.resolve(undefined)
    await vi.advanceTimersByTimeAsync(0)

    expect(api.closeDocument).toHaveBeenCalledTimes(1)
  })

  it('closes the old document id when the same model remounts quickly', async () => {
    vi.resetModules()
    const api = createLspApi()
    installWindowApi(api)
    setupMonacoHarness()
    const { registerMonacoLspDocument } = await import('./monaco-lsp')

    const disposeFirst = registerMonacoLspDocument(monaco, documentArgs('first'))
    await vi.waitFor(() => expect(api.openDocument).toHaveBeenCalledTimes(1))
    const openDocumentMock = vi.mocked(api.openDocument)
    const firstDocumentId = openDocumentMock.mock.calls[0][0].documentId

    disposeFirst()
    const disposeSecond = registerMonacoLspDocument(monaco, documentArgs('second'))
    await vi.waitFor(() => expect(api.openDocument).toHaveBeenCalledTimes(2))
    const secondDocumentId = openDocumentMock.mock.calls[1][0].documentId

    expect(secondDocumentId).not.toBe(firstDocumentId)
    await vi.waitFor(() =>
      expect(api.closeDocument).toHaveBeenCalledWith(
        expect.objectContaining({ documentId: firstDocumentId })
      )
    )

    disposeSecond()
  })

  it('uses completion text edits without resending full document content per request', async () => {
    vi.resetModules()
    const api = createLspApi({
      completion: vi.fn(async () => ({
        isIncomplete: false,
        items: [
          {
            label: 'alpha',
            kind: 22,
            insertText: 'ignored',
            textEdit: {
              range: { start: { line: 0, character: 1 }, end: { line: 0, character: 4 } },
              newText: 'alpha()'
            },
            additionalTextEdits: [
              {
                range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } },
                newText: '#include <alpha.h>\n'
              }
            ]
          }
        ]
      }))
    })
    installWindowApi(api)
    const { model, completionProviders } = setupMonacoHarness()
    const getValueSpy = vi.spyOn(model, 'getValue')
    const { registerMonacoLspDocument, updateMonacoLspDocumentContent } =
      await import('./monaco-lsp')

    const dispose = registerMonacoLspDocument(monaco, documentArgs())
    await vi.waitFor(() => expect(api.openDocument).toHaveBeenCalledTimes(1))

    const provider = completionProviders.get('c')
    if (!provider) {
      throw new Error('expected C completion provider to be registered')
    }
    updateMonacoLspDocumentContent(model.uri.toString(), 'struct Alpha alpha;')
    const result = await provider.provideCompletionItems(
      model,
      new monaco.Position(1, 7),
      completionContext(),
      cancellationToken(false)
    )

    expect(getValueSpy).not.toHaveBeenCalled()
    expect(api.changeDocument).toHaveBeenCalledWith(
      expect.objectContaining({ content: 'struct Alpha alpha;' })
    )
    expect(api.completion).toHaveBeenCalledWith(
      expect.not.objectContaining({ content: expect.any(String) })
    )
    expect(result?.suggestions[0]).toMatchObject({
      label: 'alpha',
      kind: monaco.languages.CompletionItemKind.Struct,
      insertText: 'alpha()',
      range: {
        startLineNumber: 1,
        startColumn: 2,
        endLineNumber: 1,
        endColumn: 5
      },
      additionalTextEdits: [
        {
          text: '#include <alpha.h>\n',
          range: {
            startLineNumber: 1,
            startColumn: 1,
            endLineNumber: 1,
            endColumn: 1
          }
        }
      ]
    })

    dispose()
  })

  it('keeps diagnostics scoped to the matching runtime environment', async () => {
    vi.resetModules()
    const diagnosticsListeners: ((event: LspDiagnosticsEvent) => void)[] = []
    const api = createLspApi({
      onDiagnostics: vi.fn((callback: (event: LspDiagnosticsEvent) => void) => {
        diagnosticsListeners.push(callback)
        return () => {}
      })
    })
    installWindowApi(api)
    const { addModel, setModelMarkers } = setupMonacoHarness('file:///runtime-a/main.c')
    const runtimeBModel = addModel('file:///runtime-b/main.c')
    const { registerMonacoLspDocument } = await import('./monaco-lsp')

    const disposeA = registerMonacoLspDocument(
      monaco,
      documentArgs('int main(void);', {
        modelUri: 'file:///runtime-a/main.c',
        runtimeEnvironmentId: 'runtime-a'
      })
    )
    const disposeB = registerMonacoLspDocument(
      monaco,
      documentArgs('int main(void);', {
        modelUri: 'file:///runtime-b/main.c',
        runtimeEnvironmentId: 'runtime-b'
      })
    )
    await vi.waitFor(() => expect(api.openDocument).toHaveBeenCalledTimes(2))

    const emitDiagnostics = diagnosticsListeners[0]
    if (!emitDiagnostics) {
      throw new Error('expected diagnostics listener to be registered')
    }
    emitDiagnostics({
      worktreePath: '/tmp/project',
      filePath: '/tmp/project/main.c',
      languageId: 'c',
      runtimeEnvironmentId: 'runtime-b',
      diagnostics: [
        {
          range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } },
          message: 'runtime-b diagnostic'
        }
      ]
    })

    expect(setModelMarkers).toHaveBeenCalledTimes(1)
    expect(setModelMarkers).toHaveBeenCalledWith(
      runtimeBModel,
      'orca-lsp',
      expect.arrayContaining([expect.objectContaining({ message: 'runtime-b diagnostic' })])
    )

    disposeA()
    disposeB()
  })

  it('retries document activation after an initial unavailable status', async () => {
    vi.resetModules()
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-05-15T12:00:00Z'))
    const api = createLspApi({
      getStatus: vi
        .fn()
        .mockResolvedValueOnce({ state: 'unavailable', languageId: 'c', reason: 'reconnecting' })
        .mockResolvedValue({ state: 'available', languageId: 'c' }),
      completion: vi.fn(async () => [{ label: 'ready' }])
    })
    installWindowApi(api)
    const { model, completionProviders } = setupMonacoHarness()
    const { registerMonacoLspDocument } = await import('./monaco-lsp')

    const dispose = registerMonacoLspDocument(monaco, documentArgs())
    await vi.advanceTimersByTimeAsync(0)
    expect(api.getStatus).toHaveBeenCalledTimes(1)
    const provider = completionProviders.get('c')
    if (!provider) {
      throw new Error('expected C completion provider to be registered')
    }

    await expect(
      provider.provideCompletionItems(
        model,
        new monaco.Position(1, 7),
        completionContext(),
        cancellationToken(false)
      )
    ).resolves.toEqual({ suggestions: [] })
    expect(api.openDocument).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(2_001)
    const result = await provider.provideCompletionItems(
      model,
      new monaco.Position(1, 7),
      completionContext(),
      cancellationToken(false)
    )

    expect(api.getStatus).toHaveBeenCalledTimes(2)
    expect(api.openDocument).toHaveBeenCalledTimes(1)
    expect(api.completion).toHaveBeenCalledTimes(1)
    expect(result?.suggestions[0]).toMatchObject({ label: 'ready' })

    dispose()
  })

  it('marks a document for status retry after an LSP request failure', async () => {
    vi.resetModules()
    const api = createLspApi({
      completion: vi
        .fn()
        .mockRejectedValueOnce(new Error('No active SSH connection for "ssh-1"'))
        .mockResolvedValue([{ label: 'ready' }])
    })
    installWindowApi(api)
    const { model, completionProviders } = setupMonacoHarness()
    const { registerMonacoLspDocument } = await import('./monaco-lsp')

    const dispose = registerMonacoLspDocument(
      monaco,
      documentArgs('int main(void);', { connectionId: 'ssh-1' })
    )
    await vi.waitFor(() => expect(api.openDocument).toHaveBeenCalledTimes(1))
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-05-15T12:00:00Z'))
    const provider = completionProviders.get('c')
    if (!provider) {
      throw new Error('expected C completion provider to be registered')
    }

    await expect(
      provider.provideCompletionItems(
        model,
        new monaco.Position(1, 7),
        completionContext(),
        cancellationToken(false)
      )
    ).resolves.toEqual({ suggestions: [] })

    await vi.advanceTimersByTimeAsync(2_001)
    const result = await provider.provideCompletionItems(
      model,
      new monaco.Position(1, 7),
      completionContext(),
      cancellationToken(false)
    )

    expect(api.getStatus).toHaveBeenCalledTimes(2)
    expect(api.openDocument).toHaveBeenCalledTimes(2)
    expect(result?.suggestions[0]).toMatchObject({ label: 'ready' })

    dispose()
  })

  it('returns single definition targets to Monaco without opening files as a side effect', async () => {
    vi.resetModules()
    const api = createLspApi({
      definition: vi.fn(async () => [
        {
          uri: 'file:///tmp/project/include/foo.h',
          range: { start: { line: 4, character: 2 }, end: { line: 4, character: 5 } }
        }
      ])
    })
    installWindowApi(api)
    const { model, definitionProviders } = setupMonacoHarness()
    const { registerMonacoLspDocument } = await import('./monaco-lsp')

    const dispose = registerMonacoLspDocument(monaco, documentArgs())
    await vi.waitFor(() => expect(api.openDocument).toHaveBeenCalledTimes(1))
    const provider = definitionProviders.get('c')
    if (!provider) {
      throw new Error('expected C definition provider to be registered')
    }

    const definitions = await provider.provideDefinition(
      model,
      new monaco.Position(1, 7),
      cancellationToken(false)
    )
    expect(Array.isArray(definitions)).toBe(true)
    if (!Array.isArray(definitions)) {
      throw new Error('expected array of definitions')
    }
    expect(definitions).toHaveLength(1)
    expect(definitions[0]).toMatchObject({
      range: {
        startLineNumber: 5,
        startColumn: 3,
        endLineNumber: 5,
        endColumn: 6
      }
    })

    dispose()
  })

  it('returns multiple definition targets to Monaco instead of forcing the first one', async () => {
    vi.resetModules()
    const api = createLspApi({
      definition: vi.fn(async () => [
        {
          uri: 'file:///tmp/project/include/foo.h',
          range: { start: { line: 4, character: 2 }, end: { line: 4, character: 5 } }
        },
        {
          uri: 'file:///tmp/project/include/bar.h',
          range: { start: { line: 8, character: 1 }, end: { line: 8, character: 4 } }
        }
      ])
    })
    installWindowApi(api)
    const { model, definitionProviders } = setupMonacoHarness()
    const { registerMonacoLspDocument } = await import('./monaco-lsp')

    const dispose = registerMonacoLspDocument(monaco, documentArgs())
    await vi.waitFor(() => expect(api.openDocument).toHaveBeenCalledTimes(1))
    const provider = definitionProviders.get('c')
    if (!provider) {
      throw new Error('expected C definition provider to be registered')
    }

    const definitions = await provider.provideDefinition(
      model,
      new monaco.Position(1, 7),
      cancellationToken(false)
    )
    expect(Array.isArray(definitions)).toBe(true)
    if (!Array.isArray(definitions)) {
      throw new Error('expected array of definitions')
    }
    expect(definitions).toHaveLength(2)
    expect(definitions[0]).toMatchObject({
      range: {
        startLineNumber: 5,
        startColumn: 3,
        endLineNumber: 5,
        endColumn: 6
      }
    })

    dispose()
  })

  it('syncs Kotlin edits before finding usages and preserves SSH ownership and positions', async () => {
    vi.resetModules()
    const api = createLspApi({
      references: vi.fn(async () => [
        {
          uri: 'file:///tmp/project/Caller.kt',
          range: { start: { line: 8, character: 3 }, end: { line: 8, character: 9 } }
        }
      ])
    })
    installWindowApi(api)
    const { model, referenceProviders, definitionProviders } = setupMonacoHarness()
    const { registerMonacoLspDocument, updateMonacoLspDocumentContent } =
      await import('./monaco-lsp')

    const dispose = registerMonacoLspDocument(
      monaco,
      documentArgs('fun expire() {}', {
        languageId: 'kotlin',
        filePath: '/tmp/project/Seat.kt',
        connectionId: 'ssh-1'
      })
    )
    await vi.waitFor(() => expect(api.openDocument).toHaveBeenCalledTimes(1))
    expect(definitionProviders.has('kotlin')).toBe(true)
    updateMonacoLspDocumentContent(model.uri.toString(), 'fun expire(id: Long) {}')
    const provider = referenceProviders.get('kotlin')
    if (!provider) {
      throw new Error('expected Kotlin reference provider to be registered')
    }
    const result = await provider.provideReferences(
      model,
      new monaco.Position(2, 5),
      { includeDeclaration: false },
      cancellationToken(false)
    )
    expect(api.references).toHaveBeenCalledWith(
      expect.objectContaining({
        connectionId: 'ssh-1',
        languageId: 'kotlin',
        includeDeclaration: false,
        position: { line: 1, character: 4 }
      })
    )
    expect(api.references).toHaveBeenCalledWith(
      expect.not.objectContaining({ content: expect.any(String) })
    )
    expect(api.changeDocument).toHaveBeenCalledWith(
      expect.objectContaining({ content: 'fun expire(id: Long) {}' })
    )
    expect(result?.[0]).toMatchObject({
      range: { startLineNumber: 9, startColumn: 4, endLineNumber: 9, endColumn: 10 }
    })
    await provider.provideReferences(
      model,
      new monaco.Position(2, 5),
      { includeDeclaration: true },
      cancellationToken(true)
    )
    expect(api.references).toHaveBeenCalledTimes(1)
    dispose()
  })
})
