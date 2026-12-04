import { extname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { throwIfSignalAborted } from '../../shared/concurrency/abort-signal-reason'
import { readNodeFileWithinLimit } from '../../shared/file-content/node-bounded-file-reader'
import type {
  LanguageNavigationDocument,
  LanguageNavigationPosition
} from '../../shared/language-navigation/language-navigation-contract'
import type { LanguageNavigationServiceQuery } from './language-navigation-service'
import { workspaceDocumentUri } from './language-navigation-paths'
import type { PublishedLanguageDiagnostics } from './languageServerDiagnostics'
import { asLanguageServerRecord, type LanguageServerStdioConnection } from './lsp-stdio-connection'

const SOURCE_READ_LIMIT_BYTES = 2 * 1024 * 1024
const DOCUMENT_PATH_CONCURRENCY = 16

type OpenDocument = { languageId: string; text: string; version: number }

async function readDocumentText(uri: string, signal: AbortSignal): Promise<string> {
  const { buffer } = await readNodeFileWithinLimit(fileURLToPath(uri), SOURCE_READ_LIMIT_BYTES, {
    regularFileOnly: true,
    signal
  })
  return buffer.toString('utf8')
}

function documentEnd(text: string): LanguageNavigationPosition {
  const lines = text.split(/\r\n|\r|\n/)
  return { line: lines.length - 1, character: lines.at(-1)?.length ?? 0 }
}

export class LanguageServerDocumentSync {
  private readonly documents = new Map<string, OpenDocument>()
  private openClose = false
  private change: 0 | 1 | 2 = 0
  private nextVersion = 0

  constructor(
    private readonly root: string,
    private readonly connection: LanguageServerStdioConnection,
    private readonly publishedDiagnostics?: PublishedLanguageDiagnostics
  ) {}

  configure(sync: unknown): void {
    const options = asLanguageServerRecord(sync)
    const change = options?.change ?? sync
    this.change = change === 1 || change === 2 ? change : 0
    this.openClose = options ? options.openClose === true : this.change !== 0
  }

  clear(): void {
    this.documents.clear()
  }

  async sync(
    input: LanguageNavigationServiceQuery,
    sourceUri: string,
    sourceLanguage: string,
    signal: AbortSignal
  ): Promise<void> {
    if (!this.openClose && this.change === 0) {
      const source = input.documents.find(({ relativePath }) => relativePath === input.relativePath)
      if (source && source.text !== (await readDocumentText(sourceUri, signal))) {
        throw new Error('Language server cannot synchronize unsaved text')
      }
      return
    }
    const next = new Map<string, Pick<LanguageNavigationDocument, 'text' | 'languageId'>>()
    for (let offset = 0; offset < input.documents.length; offset += DOCUMENT_PATH_CONCURRENCY) {
      throwIfSignalAborted(signal)
      const batch = await Promise.all(
        input.documents.slice(offset, offset + DOCUMENT_PATH_CONCURRENCY).map(async (doc) => {
          if (
            input.provider.documents[extname(doc.relativePath).toLowerCase()] !== doc.languageId
          ) {
            return null
          }
          const uri =
            doc.relativePath === input.relativePath
              ? sourceUri
              : await workspaceDocumentUri(this.root, doc.relativePath)
          return uri ? { uri, doc } : null
        })
      )
      for (const entry of batch) {
        if (entry && (!next.has(entry.uri) || entry.doc.relativePath === input.relativePath)) {
          next.set(entry.uri, entry.doc)
        }
      }
    }
    if (!next.has(sourceUri)) {
      next.set(sourceUri, {
        text: await readDocumentText(sourceUri, signal),
        languageId: sourceLanguage
      })
    }
    throwIfSignalAborted(signal)
    for (const [uri, previous] of this.documents) {
      if (next.get(uri)?.languageId !== previous.languageId) {
        if (this.openClose) {
          this.connection.notify('textDocument/didClose', { textDocument: { uri } })
        } else {
          const text = await readDocumentText(uri, signal).catch(() => undefined)
          throwIfSignalAborted(signal)
          if (text !== undefined) {
            await this.syncDocument(uri, { languageId: previous.languageId, text }, signal)
          }
        }
        this.documents.delete(uri)
        this.publishedDiagnostics?.close(uri)
      }
    }
    for (const [uri, doc] of next) {
      await this.syncDocument(uri, doc, signal)
    }
    if (this.change === 0 && this.documents.get(sourceUri)?.text !== next.get(sourceUri)?.text) {
      throw new Error('Language server cannot synchronize unsaved text')
    }
  }

  private async syncDocument(
    uri: string,
    doc: Pick<LanguageNavigationDocument, 'text' | 'languageId'>,
    signal: AbortSignal
  ): Promise<void> {
    throwIfSignalAborted(signal)
    const previous = this.documents.get(uri)
    if (doc.text === previous?.text || (previous && this.change === 0)) {
      return
    }
    const version = this.openClose ? (previous?.version ?? -1) + 1 : this.nextVersion++
    const { text, languageId } = doc
    if (!previous && this.openClose) {
      this.publishedDiagnostics?.expect(uri, version, true)
      this.connection.notify('textDocument/didOpen', {
        textDocument: { uri, version, text, languageId }
      })
    } else {
      const previousText =
        this.change === 2 ? (previous?.text ?? (await readDocumentText(uri, signal))) : undefined
      throwIfSignalAborted(signal)
      const range =
        previousText === undefined
          ? undefined
          : { start: { line: 0, character: 0 }, end: documentEnd(previousText) }
      this.publishedDiagnostics?.expect(uri, version, false)
      this.connection.notify('textDocument/didChange', {
        textDocument: { uri, version },
        contentChanges: [{ range, text }]
      })
    }
    this.documents.set(uri, { text, languageId, version })
  }
}
