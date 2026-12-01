import { describe, expect, it, vi } from 'vitest'
import type * as Monaco from 'monaco-editor'
import type { LspDocumentSync } from './lsp-document-sync'
import { registerLspNavigationProviders } from './lsp-navigation-providers'

type Provider = Record<string, (...args: unknown[]) => Promise<unknown>>

function textModel(uri: string, languageId = 'typescript') {
  return {
    uri: { toString: () => uri, scheme: 'file', path: uri.slice(7), fsPath: uri.slice(7) },
    getLanguageId: () => languageId,
    getOffsetAt: ({ column }: { column: number }) => column - 1,
    getPositionAt: (offset: number) => ({ lineNumber: 1, column: offset + 1 }),
    isDisposed: () => false
  }
}

function lspRange(line: number) {
  return { start: { line, character: 0 }, end: { line, character: 3 } }
}

function setup(client: { request: ReturnType<typeof vi.fn> } | null) {
  const registeredLanguages: unknown[] = []
  const target = textModel('file:///repo/b.ts')
  const worker = {
    getQuickInfoAtPosition: vi.fn().mockResolvedValue({
      displayParts: [{ text: 'const ' }, { text: 'a: number' }],
      documentation: [{ text: 'Docs' }],
      textSpan: { start: 6, length: 1 }
    }),
    getDefinitionAtPosition: vi.fn().mockResolvedValue([
      { fileName: 'file:///repo/b.ts', textSpan: { start: 2, length: 3 } },
      { fileName: 'file:///repo/missing.ts', textSpan: { start: 0, length: 1 } }
    ]),
    getReferencesAtPosition: vi.fn().mockResolvedValue([])
  }
  const providers: Record<string, Provider> = {}
  const register = (name: string) => (languages: unknown, provider: Provider) => {
    registeredLanguages.push(languages)
    providers[name] = provider
    return { dispose: () => {} }
  }
  const monaco = {
    languages: {
      registerDefinitionProvider: register('definition'),
      registerReferenceProvider: register('references'),
      registerHoverProvider: register('hover')
    },
    typescript: {
      getTypeScriptWorker: async () => async () => worker,
      getJavaScriptWorker: async () => async () => worker
    },
    editor: {
      getModel: (uri: { toString(): string }) =>
        uri.toString() === 'file:///repo/b.ts' ? target : null
    },
    Uri: { parse: (value: string) => textModel(value).uri }
  }
  const sync = { clientFor: vi.fn().mockResolvedValue(client) }
  registerLspNavigationProviders(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the providers only touch the members faked above.
    monaco as unknown as typeof Monaco,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the providers only call clientFor.
    sync as unknown as LspDocumentSync
  )
  return { providers, worker, target, registeredLanguages }
}

describe('registerLspNavigationProviders worker fallback', () => {
  const position = { lineNumber: 1, column: 7 }

  it('uses the TS worker for hover and definition when no LSP client owns the model', async () => {
    const { providers, worker, target } = setup(null)
    const model = textModel('file:///repo/a.ts')
    const hover = await providers.hover.provideHover(model, position)
    expect(worker.getQuickInfoAtPosition).toHaveBeenCalledWith('file:///repo/a.ts', 6)
    expect(hover).toEqual({
      range: { startLineNumber: 1, startColumn: 7, endLineNumber: 1, endColumn: 8 },
      contents: [{ value: '```typescript\nconst a: number\n```\n' }, { value: 'Docs' }]
    })
    const definition = await providers.definition.provideDefinition(model, position)
    expect(definition).toEqual([
      {
        uri: target.uri,
        range: { startLineNumber: 1, startColumn: 3, endLineNumber: 1, endColumn: 6 }
      }
    ])
  })

  it('never calls the worker when an LSP client owns the model', async () => {
    const client = { request: vi.fn().mockResolvedValue(null) }
    const { providers, worker } = setup(client)
    const model = textModel('file:///repo/a.ts')
    await providers.hover.provideHover(model, position)
    await providers.definition.provideDefinition(model, position)
    await providers.references.provideReferences(model, position, {})
    expect(client.request).toHaveBeenCalledTimes(3)
    expect(worker.getQuickInfoAtPosition).not.toHaveBeenCalled()
    expect(worker.getDefinitionAtPosition).not.toHaveBeenCalled()
    expect(worker.getReferencesAtPosition).not.toHaveBeenCalled()
  })

  it('returns nothing for a non-TS model without a client', async () => {
    const { providers, worker } = setup(null)
    expect(
      await providers.hover.provideHover(textModel('file:///repo/a.rb', 'ruby'), position)
    ).toBeNull()
    expect(worker.getQuickInfoAtPosition).not.toHaveBeenCalled()
  })

  it('jumps to one of two same-file definitions for php only', async () => {
    const sameFileTwice = [
      { uri: 'file:///repo/b.ts', range: lspRange(4) },
      { uri: 'file:///repo/b.ts', range: lspRange(9) }
    ]
    const client = { request: vi.fn().mockResolvedValue(sameFileTwice) }
    const { providers } = setup(client)
    const php = await providers.definition.provideDefinition(
      textModel('file:///repo/a.php', 'php'),
      position
    )
    const typescript = await providers.definition.provideDefinition(
      textModel('file:///repo/a.ts'),
      position
    )
    expect(php).toHaveLength(1)
    expect(typescript).toHaveLength(2)
  })

  it('registers every provider for php', () => {
    const { registeredLanguages } = setup(null)
    expect(registeredLanguages).toHaveLength(3)
    for (const languages of registeredLanguages) {
      expect(languages).toContain('php')
    }
  })

  it('returns nothing for php without a client on hover, definition and references', async () => {
    const { providers, worker } = setup(null)
    const model = textModel('file:///repo/a.php', 'php')
    expect(await providers.hover.provideHover(model, position)).toBeNull()
    expect(await providers.definition.provideDefinition(model, position)).toBeNull()
    expect(await providers.references.provideReferences(model, position, {})).toBeNull()
    expect(worker.getQuickInfoAtPosition).not.toHaveBeenCalled()
    expect(worker.getDefinitionAtPosition).not.toHaveBeenCalled()
    expect(worker.getReferencesAtPosition).not.toHaveBeenCalled()
  })
})
