import { realpath } from 'node:fs/promises'
import { extname, basename, isAbsolute } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type {
  LanguageNavigationDocument,
  LanguageNavigationPosition,
  LanguageNavigationResult
} from '../../shared/language-navigation/language-navigation-contract'
import { throwIfSignalAborted } from '../../shared/concurrency/abort-signal-reason'
import { readNodeFileWithinLimit } from '../../shared/file-content/node-bounded-file-reader'
import { isWslUncPath } from '../../shared/file-access/wsl-paths'
import { normalizeLanguageServerLocations, workspaceDocumentUri } from './language-navigation-paths'
import { asLanguageServerRecord, LanguageServerStdioConnection } from './lsp-stdio-connection'
import { PublishedLanguageDiagnostics, pullLanguageDiagnostics } from './languageServerDiagnostics'
import { LanguageServerWorkspaceWatch } from './lsp-workspace-watch'
import type { LanguageNavigationServiceQuery } from './language-navigation-service'

const INITIALIZE_TIMEOUT_MS = 10_000
const QUERY_TIMEOUT_MS = 25_000
const SOURCE_READ_LIMIT_BYTES = 2 * 1024 * 1024
const DOCUMENT_PATH_CONCURRENCY = 16

type OpenDocument = { languageId: string; text: string; version: number }

function documentEnd(text: string): LanguageNavigationPosition {
  const lines = text.split(/\r\n|\r|\n/)
  return { line: lines.length - 1, character: lines.at(-1)?.length ?? 0 }
}

export class LanguageServerSession {
  private readonly documents = new Map<string, OpenDocument>()
  private readonly watch: LanguageServerWorkspaceWatch
  private readonly connection: LanguageServerStdioConnection
  private readonly rootUri: string
  private readonly folders: { uri: string; name: string }[]
  private readonly diagnosticsEnabled: boolean
  private incremental = false
  private supportsReferences = false
  private supportsImplementation = false
  private supportsDefinition = false
  private readonly publishedDiagnostics?: PublishedLanguageDiagnostics
  private diagnosticProvider?: Record<string, unknown>

  static async start(
    input: LanguageNavigationServiceQuery,
    signal: AbortSignal,
    onFailure: (error: Error) => void,
    onWatchInvalidated: () => void
  ): Promise<LanguageServerSession> {
    if (!isAbsolute(input.workspaceRoot)) {
      throw new Error('Language server needs an absolute workspace root')
    }
    if (process.platform === 'win32' && isWslUncPath(input.workspaceRoot)) {
      // A Windows server would poll UNC paths after the distro stops and can wake it.
      throw new Error('Language server needs the WSL workspace host')
    }
    const root = await realpath(input.workspaceRoot)
    await input.provider.verifyBeforeSpawn?.()
    throwIfSignalAborted(signal)
    const session = new LanguageServerSession(root, input.provider, onFailure, onWatchInvalidated)
    try {
      await session.initialize(signal)
      return session
    } catch (error) {
      await session.close(false)
      throw error
    }
  }

  private constructor(
    private readonly root: string,
    provider: LanguageNavigationServiceQuery['provider'],
    onFailure: (error: Error) => void,
    onWatchInvalidated: () => void
  ) {
    this.diagnosticsEnabled = provider.diagnostics === true
    this.publishedDiagnostics = provider.publishesDiagnostics
      ? new PublishedLanguageDiagnostics()
      : undefined
    this.rootUri = pathToFileURL(root).href
    this.folders = [{ uri: this.rootUri, name: basename(root) || root }]
    this.watch = new LanguageServerWorkspaceWatch(
      root,
      (changes) => this.connection.notify('workspace/didChangeWatchedFiles', { changes }),
      onWatchInvalidated
    )
    this.connection = new LanguageServerStdioConnection(
      provider.command,
      provider.args,
      root,
      (method, params) => this.handleServerRequest(method, params),
      onFailure,
      (method, params) => this.publishedDiagnostics?.receive(method, params)
    )
  }

  async query(
    input: LanguageNavigationServiceQuery,
    signal: AbortSignal
  ): Promise<Extract<LanguageNavigationResult, { kind: 'ok' | 'diagnostics' }>> {
    const supported = {
      references: this.supportsReferences,
      implementation: this.supportsImplementation,
      definition: this.supportsDefinition,
      diagnostic:
        input.provider.diagnostics && (this.diagnosticProvider || this.publishedDiagnostics)
    }
    if (!supported[input.kind]) {
      throw new Error('Language server does not provide the requested capability')
    }
    const sourceUri = await workspaceDocumentUri(this.root, input.relativePath)
    const sourceLanguage = input.provider.documents[extname(input.relativePath).toLowerCase()]
    if (!sourceUri || !sourceLanguage) {
      throw new Error('Language server source is unavailable')
    }
    await this.syncDocuments(input, sourceUri, sourceLanguage, signal)
    if (input.kind === 'diagnostic') {
      const items = this.publishedDiagnostics
        ? await this.publishedDiagnostics.wait(sourceUri, signal)
        : await pullLanguageDiagnostics(
            this.connection,
            sourceUri,
            this.diagnosticProvider?.identifier,
            QUERY_TIMEOUT_MS,
            signal
          )
      return { kind: 'diagnostics', items }
    }
    const params = { textDocument: { uri: sourceUri }, position: input.position }
    const result = await this.connection.request(
      `textDocument/${input.kind}`,
      input.kind === 'references'
        ? { ...params, context: { includeDeclaration: input.includeDeclaration ?? true } }
        : params,
      QUERY_TIMEOUT_MS,
      signal
    )
    return { kind: 'ok', ...(await normalizeLanguageServerLocations(this.root, result, signal)) }
  }

  async close(graceful = true): Promise<void> {
    this.documents.clear()
    await Promise.all([this.watch.dispose(), this.connection.close(graceful)])
  }

  private async initialize(signal: AbortSignal): Promise<void> {
    const reply = asLanguageServerRecord(
      await this.connection.request(
        'initialize',
        {
          processId: process.pid,
          rootUri: this.rootUri,
          workspaceFolders: this.folders,
          capabilities: {
            general: { positionEncodings: ['utf-16'] },
            workspace: {
              configuration: true,
              workspaceFolders: true,
              didChangeWatchedFiles: { dynamicRegistration: true, relativePatternSupport: true }
            },
            textDocument: {
              references: {},
              implementation: { linkSupport: true },
              ...(this.publishedDiagnostics
                ? { publishDiagnostics: { versionSupport: true } }
                : this.diagnosticsEnabled
                  ? { diagnostic: { dynamicRegistration: false, relatedDocumentSupport: false } }
                  : {})
            }
          }
        },
        INITIALIZE_TIMEOUT_MS,
        signal
      )
    )
    const capabilities = asLanguageServerRecord(reply?.capabilities)
    if (
      !capabilities ||
      (capabilities.positionEncoding && capabilities.positionEncoding !== 'utf-16')
    ) {
      throw new Error('Language server returned unsupported capabilities')
    }
    const sync = capabilities.textDocumentSync
    this.incremental = (asLanguageServerRecord(sync)?.change ?? sync) === 2
    this.supportsReferences =
      capabilities.referencesProvider === true ||
      asLanguageServerRecord(capabilities.referencesProvider) !== undefined
    this.supportsImplementation =
      capabilities.implementationProvider === true ||
      asLanguageServerRecord(capabilities.implementationProvider) !== undefined
    this.supportsDefinition =
      capabilities.definitionProvider === true ||
      asLanguageServerRecord(capabilities.definitionProvider) !== undefined
    this.diagnosticProvider = asLanguageServerRecord(capabilities.diagnosticProvider)
    this.connection.notify('initialized', {})
  }

  private async syncDocuments(
    input: LanguageNavigationServiceQuery,
    sourceUri: string,
    sourceLanguage: string,
    signal: AbortSignal
  ): Promise<void> {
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
      const { buffer } = await readNodeFileWithinLimit(
        fileURLToPath(sourceUri),
        SOURCE_READ_LIMIT_BYTES,
        {
          regularFileOnly: true,
          signal
        }
      )
      next.set(sourceUri, { text: buffer.toString('utf8'), languageId: sourceLanguage })
    }
    throwIfSignalAborted(signal)
    for (const [uri, previous] of this.documents) {
      if (next.get(uri)?.languageId !== previous.languageId) {
        this.connection.notify('textDocument/didClose', { textDocument: { uri } })
        this.documents.delete(uri)
        this.publishedDiagnostics?.close(uri)
      }
    }
    for (const [uri, doc] of next) {
      this.syncDocument(uri, doc)
    }
  }

  private syncDocument(
    uri: string,
    doc: Pick<LanguageNavigationDocument, 'text' | 'languageId'>
  ): void {
    const previous = this.documents.get(uri)
    if (doc.text === previous?.text) {
      return
    }
    const version = (previous?.version ?? -1) + 1
    const { text, languageId } = doc
    this.publishedDiagnostics?.expect(uri, version, !previous)
    if (!previous) {
      this.connection.notify('textDocument/didOpen', {
        textDocument: { uri, version, text, languageId }
      })
    } else {
      const range = this.incremental
        ? { start: { line: 0, character: 0 }, end: documentEnd(previous.text) }
        : undefined
      this.connection.notify('textDocument/didChange', {
        textDocument: { uri, version },
        contentChanges: [{ range, text }]
      })
    }
    this.documents.set(uri, { text, languageId, version })
  }

  private handleServerRequest(method: string, params: unknown): unknown {
    switch (method) {
      case 'workspace/workspaceFolders':
        return this.folders
      case 'workspace/configuration': {
        const items = asLanguageServerRecord(params)?.items
        return Array.isArray(items) ? items.map(() => ({})) : []
      }
      case 'client/registerCapability':
        return this.watch.register(params).then(() => null)
      case 'client/unregisterCapability':
        this.watch.unregister(params)
        return null
      case 'window/workDoneProgress/create':
      case 'window/showMessageRequest':
        return null
      case 'workspace/applyEdit':
        return { applied: false }
      default:
        return undefined
    }
  }
}
