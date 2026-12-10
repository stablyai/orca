import { randomUUID } from 'node:crypto'
import {
  languageAutoImportCompletionSchema,
  languageAutoImportEditSchema,
  type LanguageAutoImportCompletion,
  type LanguageAutoImportEdit,
  type LanguageNavigationPosition,
  type LanguageNavigationResult,
  type LanguageNavigationServerQuery
} from '../../shared/language-navigation/language-navigation-contract'
import type { OpenDocument } from './lsp-document-sync'
import { asLanguageServerRecord, type LanguageServerStdioConnection } from './lsp-stdio-connection'

type CompletionBatch = {
  document: OpenDocument
  entries: Record<string, unknown>[]
}

export class TypeScriptAutoImports {
  static readonly clientCapability = {
    completionItem: {
      labelDetailsSupport: true,
      resolveSupport: { properties: ['additionalTextEdits'] }
    }
  }

  private readonly batches = new Map<string, CompletionBatch>()

  constructor(private readonly connection: LanguageServerStdioConnection) {}

  async query(
    {
      kind,
      position,
      completionId
    }: Pick<LanguageNavigationServerQuery, 'kind' | 'position' | 'completionId'>,
    uri: string,
    document: OpenDocument | undefined,
    signal: AbortSignal
  ): Promise<Extract<LanguageNavigationResult, { kind: 'completions' | 'completionEdits' }>> {
    if (kind === 'completion' && document && position) {
      return {
        kind: 'completions',
        items: await this.suggest(uri, document, position, signal)
      }
    }
    return {
      kind: 'completionEdits',
      edits: document && completionId ? await this.resolve(completionId, document, signal) : []
    }
  }

  private async suggest(
    uri: string,
    document: OpenDocument,
    position: LanguageNavigationPosition,
    signal: AbortSignal
  ): Promise<LanguageAutoImportCompletion[]> {
    const result = await this.connection.request(
      'textDocument/completion',
      { textDocument: { uri }, position, context: { triggerKind: 1 } },
      5_000,
      signal
    )
    const rawItems = Array.isArray(result) ? result : asLanguageServerRecord(result)?.items
    const items: LanguageAutoImportCompletion[] = []
    const entries: CompletionBatch['entries'] = []
    const batchId = randomUUID()
    for (const raw of Array.isArray(rawItems) ? rawItems : []) {
      const entry = asLanguageServerRecord(raw)
      const data = asLanguageServerRecord(entry?.data)
      if (!entry || !asLanguageServerRecord(data?.autoImport)) {
        continue
      }
      const parsed = languageAutoImportCompletionSchema.safeParse({
        ...entry,
        id: `${batchId}:${items.length}`,
        source: asLanguageServerRecord(entry.labelDetails)?.description ?? data?.source
      })
      if (parsed.success) {
        items.push(parsed.data)
        entries.push(entry)
        if (items.length === 500) {
          break
        }
      }
    }
    if (entries.length) {
      this.batches.set(batchId, { document, entries })
      if (this.batches.size > 8) {
        const oldest = this.batches.keys().next()
        if (!oldest.done) {
          this.batches.delete(oldest.value)
        }
      }
    }
    return items
  }

  private async resolve(
    id: string,
    document: OpenDocument,
    signal: AbortSignal
  ): Promise<LanguageAutoImportEdit[]> {
    const [batchId, index] = id.split(':')
    const batch = this.batches.get(batchId)
    const entry = batch?.document === document ? batch.entries[Number(index)] : undefined
    if (!entry) {
      return []
    }
    const result = asLanguageServerRecord(
      await this.connection.request('completionItem/resolve', entry, 5_000, signal)
    )
    const edits = result?.additionalTextEdits
    if (!Array.isArray(edits) || edits.length > 32) {
      return []
    }
    const parsed: LanguageAutoImportEdit[] = []
    for (const edit of edits) {
      const validated = languageAutoImportEditSchema.safeParse(edit)
      if (!validated.success) {
        return []
      }
      parsed.push(validated.data)
    }
    return parsed
  }
}
