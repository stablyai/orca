// @vitest-environment happy-dom
import * as monaco from 'monaco-editor/esm/vs/editor/editor.api.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LspDocumentChange, LspLocation } from '../../../shared/lsp-types'
import {
  cancellationToken,
  completionContext,
  createLspApi,
  deferred,
  documentArgs,
  installWindowApi,
  setupMonacoHarness
} from './monaco-lsp.test-fixture'
import { documentationToMarkdown, hoverContents } from './monaco-lsp-conversions'

afterEach(() => {
  vi.useRealTimers()
  for (const model of monaco.editor.getModels()) {
    model.dispose()
  }
  vi.restoreAllMocks()
  Reflect.deleteProperty(window, 'api')
})

function requireProvider<T>(provider: T | undefined): T {
  if (!provider) {
    throw new Error('expected the C provider to be registered')
  }
  return provider
}

describe('monaco-lsp document sync', () => {
  it('resends older text when an undo lands while a newer write is in flight', async () => {
    vi.resetModules()
    const write = deferred<undefined>()
    const writes: string[] = []
    const changeDocument = vi.fn(async (args: LspDocumentChange) => {
      writes.push(args.content)
      if (args.content === 'int b;') {
        await write.promise
      }
    })
    const definitionRequest = vi.fn(async (): Promise<LspLocation[]> => [])
    const api = createLspApi({ changeDocument, definition: definitionRequest })
    installWindowApi(api)
    const { model, completionProviders, definitionProviders } = setupMonacoHarness()
    const { registerMonacoLspDocument, updateMonacoLspDocumentContent } =
      await import('./monaco-lsp')
    const dispose = registerMonacoLspDocument(monaco, documentArgs('int a;'))
    await vi.waitFor(() => expect(api.openDocument).toHaveBeenCalledTimes(1))
    const position = new monaco.Position(1, 5)

    updateMonacoLspDocumentContent(model.uri.toString(), 'int b;')
    const completion = requireProvider(completionProviders.get('c')).provideCompletionItems(
      model,
      position,
      completionContext(),
      cancellationToken(false)
    )
    await vi.waitFor(() => expect(writes).toEqual(['int b;']))
    updateMonacoLspDocumentContent(model.uri.toString(), 'int a;')
    const definition = requireProvider(definitionProviders.get('c')).provideDefinition(
      model,
      position,
      cancellationToken(false)
    )
    write.resolve(undefined)
    await Promise.all([completion, definition])

    expect(writes).toEqual(['int b;', 'int a;'])
    expect(changeDocument.mock.invocationCallOrder[1]).toBeLessThan(
      definitionRequest.mock.invocationCallOrder[0]
    )
    dispose()
  })

  it('closes the backend document after a failed request marked it unavailable', async () => {
    vi.resetModules()
    const api = createLspApi({
      completion: vi.fn().mockRejectedValueOnce(new Error('LSP request timed out'))
    })
    installWindowApi(api)
    const { model, completionProviders } = setupMonacoHarness()
    const { registerMonacoLspDocument } = await import('./monaco-lsp')
    const dispose = registerMonacoLspDocument(monaco, documentArgs())
    await vi.waitFor(() => expect(api.openDocument).toHaveBeenCalledTimes(1))

    await requireProvider(completionProviders.get('c')).provideCompletionItems(
      model,
      new monaco.Position(1, 5),
      completionContext(),
      cancellationToken(false)
    )
    dispose()

    await vi.waitFor(() => expect(api.closeDocument).toHaveBeenCalledTimes(1))
  })

  function setupUnavailableOnce() {
    vi.resetModules()
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-05-15T12:00:00Z'))
    const api = createLspApi({
      getStatus: vi
        .fn()
        .mockResolvedValueOnce({ state: 'unavailable', languageId: 'c', reason: 'reconnecting' })
        .mockResolvedValue({ state: 'available', languageId: 'c' })
    })
    installWindowApi(api)
    return { api, ...setupMonacoHarness() }
  }

  it('joins a reopen another request already started', async () => {
    const { api, model, completionProviders } = setupUnavailableOnce()
    const { registerMonacoLspDocument } = await import('./monaco-lsp')
    const dispose = registerMonacoLspDocument(monaco, documentArgs())
    const provider = requireProvider(completionProviders.get('c'))
    const complete = () =>
      provider.provideCompletionItems(
        model,
        new monaco.Position(1, 5),
        completionContext(),
        cancellationToken(false)
      )

    await vi.advanceTimersByTimeAsync(2_001)
    await Promise.all([complete(), complete()])

    expect(api.getStatus).toHaveBeenCalledTimes(2)
    expect(api.openDocument).toHaveBeenCalledTimes(1)
    dispose()
  })

  it('does not start a reopen after the last view releases the document', async () => {
    const { api, model, completionProviders } = setupUnavailableOnce()
    const { registerMonacoLspDocument } = await import('./monaco-lsp')
    const dispose = registerMonacoLspDocument(monaco, documentArgs())
    const provider = requireProvider(completionProviders.get('c'))
    await vi.advanceTimersByTimeAsync(2_001)

    const pending = provider.provideCompletionItems(
      model,
      new monaco.Position(1, 5),
      completionContext(),
      cancellationToken(false)
    )
    dispose()
    await pending
    await vi.advanceTimersByTimeAsync(0)

    expect(api.getStatus).toHaveBeenCalledTimes(1)
    expect(api.openDocument).not.toHaveBeenCalled()
  })

  it('keeps a newer definition preview when an older reply arrives last', async () => {
    vi.resetModules()
    const target = (line: number): LspLocation[] => [
      {
        uri: 'file:///tmp/project/foo.c',
        range: { start: { line, character: 0 }, end: { line, character: 3 } }
      }
    ]
    const older = deferred<LspLocation[]>()
    const newer = deferred<LspLocation[]>()
    const api = createLspApi({
      definition: vi
        .fn()
        .mockImplementationOnce(() => older.promise)
        .mockImplementationOnce(() => newer.promise)
    })
    installWindowApi(api)
    const { model, definitionProviders } = setupMonacoHarness()
    const { registerMonacoLspDocument } = await import('./monaco-lsp')
    const dispose = registerMonacoLspDocument(monaco, documentArgs())
    await vi.waitFor(() => expect(api.openDocument).toHaveBeenCalledTimes(1))
    const provider = requireProvider(definitionProviders.get('c'))
    const define = () =>
      provider.provideDefinition(model, new monaco.Position(1, 5), cancellationToken(false))

    const first = define()
    await vi.waitFor(() => expect(api.definition).toHaveBeenCalledTimes(1))
    const second = define()
    await vi.waitFor(() => expect(api.definition).toHaveBeenCalledTimes(2))
    newer.resolve(target(2))
    const newerResult = await second
    if (!Array.isArray(newerResult)) {
      throw new Error('expected definition locations')
    }
    older.resolve(target(1))
    await first

    expect(newerResult).toHaveLength(1)
    expect(monaco.editor.getModel(newerResult[0].uri)?.isDisposed() ?? true).toBe(false)
    dispose()
  })

  it('asks Monaco to re-request completions for an incomplete list', async () => {
    vi.resetModules()
    const api = createLspApi({
      completion: vi.fn(async () => ({ isIncomplete: true, items: [{ label: 'partial' }] }))
    })
    installWindowApi(api)
    const { model, completionProviders } = setupMonacoHarness()
    const { registerMonacoLspDocument } = await import('./monaco-lsp')
    const dispose = registerMonacoLspDocument(monaco, documentArgs())
    await vi.waitFor(() => expect(api.openDocument).toHaveBeenCalledTimes(1))

    const result = await requireProvider(completionProviders.get('c')).provideCompletionItems(
      model,
      new monaco.Position(1, 5),
      completionContext(),
      cancellationToken(false)
    )

    expect(result).toMatchObject({ incomplete: true, suggestions: [{ label: 'partial' }] })
    dispose()
  })
})

describe('monaco-lsp markup conversion', () => {
  it('renders plaintext hovers literally and markdown documentation as markdown', () => {
    expect(hoverContents({ contents: { kind: 'plaintext', value: '*req*\nnext' } })).toEqual([
      { value: '\\*req\\*\n\nnext' }
    ])
    expect(hoverContents({ contents: { kind: 'markdown', value: '**bold**' } })).toEqual([
      { value: '**bold**' }
    ])
    expect(documentationToMarkdown({ kind: 'markdown', value: '**Returns**' })).toEqual({
      value: '**Returns**'
    })
    expect(documentationToMarkdown({ kind: 'plaintext', value: '**Returns**' })).toBe('**Returns**')
  })
})
