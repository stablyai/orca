import type {
  LspCompletionResult,
  LspDiagnostic,
  LspHover,
  LspLocation,
  LspPosition
} from '../../shared/lsp-types'
import type { LanguageServerCommand } from './language-server-registry'
import {
  LspJsonRpcTransport,
  type JsonRpcNotification,
  type JsonRpcRequest
} from './lsp-jsonrpc-transport'
import {
  buildInitializeParams,
  endPosition,
  extractTextDocumentSync,
  lspDocumentKey,
  lspPathToUri,
  lspUriToPath,
  parseCompletionResult,
  parseHoverResult,
  parseLocationsResult,
  parsePublishDiagnosticsParams,
  parseWorkspaceConfigurationItemCount,
  type TextDocumentSyncCapabilities
} from './lsp-protocol-payloads'

type OpenDocument = {
  filePath: string
  languageId: string
  text: string
  version: number
}

export type LspProcessSessionOptions = {
  rootPath: string
  languageId: string
  server: LanguageServerCommand
  /** Directory passed through server.workspaceDataFlag. */
  workspaceDataDir?: string
  connectionId?: string
  onDiagnostics?: (event: {
    filePath: string
    languageId: string
    diagnostics: LspDiagnostic[]
  }) => void
}

export type LspProcessStats = {
  startedAt: number
  initializedAt: number
  requestCount: number
  notificationCount: number
  openDocumentCount: number
}

const DEFAULT_REQUEST_TIMEOUT_MS = 8_000

export class LspProcessSession {
  private readonly rootPath: string
  private readonly languageId: string
  private readonly server: LanguageServerCommand
  private readonly onDiagnostics?: LspProcessSessionOptions['onDiagnostics']
  private readonly transport: LspJsonRpcTransport
  private documents = new Map<string, OpenDocument>()
  private initializePromise: Promise<void> | null = null
  private initializeFailed = false
  private textDocumentSync: TextDocumentSyncCapabilities = { change: 1, openClose: true }
  private startedAt = 0
  private initializedAt = 0

  constructor(options: LspProcessSessionOptions) {
    this.rootPath = options.rootPath
    this.languageId = options.languageId
    this.server = options.server
    this.onDiagnostics = options.onDiagnostics
    const dataArgs =
      options.server.workspaceDataFlag && options.workspaceDataDir
        ? [options.server.workspaceDataFlag, options.workspaceDataDir]
        : []
    this.transport = new LspJsonRpcTransport({
      command: options.server.command,
      args: [...options.server.args, ...dataArgs],
      cwd: options.rootPath,
      label: options.languageId,
      onRequest: (message) => this.handleServerRequest(message),
      onNotification: (message) => this.handleNotification(message)
    })
  }

  private get requestTimeoutMs(): number {
    return this.server.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS
  }

  getStats(): LspProcessStats {
    const counts = this.transport.getMessageCounts()
    return {
      startedAt: this.startedAt,
      initializedAt: this.initializedAt,
      requestCount: counts.requestCount,
      notificationCount: counts.notificationCount,
      openDocumentCount: this.documents.size
    }
  }

  getOpenDocumentCount(): number {
    return this.documents.size
  }

  async openDocument(filePath: string, languageId: string, text: string): Promise<void> {
    await this.ensureInitialized()
    const uri = lspPathToUri(filePath)
    const key = lspDocumentKey(filePath)
    if (this.documents.has(key)) {
      await this.changeDocument(filePath, text)
      return
    }
    this.documents.set(key, { filePath, languageId, text, version: 1 })
    if (!this.textDocumentSync.openClose) {
      return
    }
    this.transport.notify('textDocument/didOpen', {
      textDocument: {
        uri,
        languageId,
        version: 1,
        text
      }
    })
  }

  async changeDocument(filePath: string, text: string): Promise<void> {
    await this.ensureInitialized()
    const uri = lspPathToUri(filePath)
    const existing = this.documents.get(lspDocumentKey(filePath))
    if (!existing) {
      await this.openDocument(filePath, this.languageId, text)
      return
    }
    if (existing.text === text) {
      return
    }
    const nextVersion = existing.version + 1
    const previousText = existing.text
    existing.text = text
    existing.version = nextVersion
    if (this.textDocumentSync.change === 0) {
      return
    }
    const contentChanges =
      this.textDocumentSync.change === 2
        ? [
            {
              range: {
                start: { line: 0, character: 0 },
                end: endPosition(previousText)
              },
              text
            }
          ]
        : [{ text }]
    this.transport.notify('textDocument/didChange', {
      textDocument: { uri, version: nextVersion },
      contentChanges
    })
  }

  async closeDocument(filePath: string): Promise<void> {
    if (!this.initializePromise) {
      return
    }
    await this.ensureInitialized().catch(() => undefined)
    const uri = lspPathToUri(filePath)
    if (!this.documents.delete(lspDocumentKey(filePath))) {
      return
    }
    if (!this.textDocumentSync.openClose) {
      return
    }
    this.transport.notify('textDocument/didClose', {
      textDocument: { uri }
    })
  }

  async completion(
    filePath: string,
    position: LspPosition,
    text?: string
  ): Promise<LspCompletionResult | null> {
    await (text !== undefined ? this.changeDocument(filePath, text) : this.ensureInitialized())
    const result = await this.transport.request(
      'textDocument/completion',
      {
        textDocument: { uri: lspPathToUri(filePath) },
        position
      },
      this.requestTimeoutMs
    )
    return parseCompletionResult(result)
  }

  async hover(filePath: string, position: LspPosition, text?: string): Promise<LspHover | null> {
    await (text !== undefined ? this.changeDocument(filePath, text) : this.ensureInitialized())
    const result = await this.transport.request(
      'textDocument/hover',
      {
        textDocument: { uri: lspPathToUri(filePath) },
        position
      },
      this.requestTimeoutMs
    )
    return parseHoverResult(result)
  }

  async definition(filePath: string, position: LspPosition, text?: string): Promise<LspLocation[]> {
    await (text !== undefined ? this.changeDocument(filePath, text) : this.ensureInitialized())
    const result = await this.transport.request(
      'textDocument/definition',
      {
        textDocument: { uri: lspPathToUri(filePath) },
        position
      },
      this.requestTimeoutMs
    )
    return parseLocationsResult(result)
  }

  async references(
    filePath: string,
    position: LspPosition,
    includeDeclaration: boolean,
    text?: string
  ): Promise<LspLocation[]> {
    await (text !== undefined ? this.changeDocument(filePath, text) : this.ensureInitialized())
    const result = await this.transport.request(
      'textDocument/references',
      {
        textDocument: { uri: lspPathToUri(filePath) },
        position,
        context: { includeDeclaration }
      },
      this.requestTimeoutMs
    )
    return Array.isArray(result) ? parseLocationsResult(result) : []
  }

  isDisposed(): boolean {
    return this.transport.isDisposed() || this.initializeFailed
  }

  initialize(): Promise<void> {
    return this.ensureInitialized()
  }

  dispose(): Promise<void> {
    // The transport already logs a teardown it could not verify.
    return this.transport.dispose().then(() => undefined)
  }

  private ensureInitialized(): Promise<void> {
    if (this.transport.isDisposed()) {
      return Promise.reject(new Error('LSP session is not running'))
    }
    if (this.initializePromise) {
      return this.initializePromise
    }
    this.initializePromise = this.start()
    return this.initializePromise
  }

  private async start(): Promise<void> {
    this.startedAt = Date.now()
    this.transport.start()
    try {
      const result = await this.transport.request(
        'initialize',
        buildInitializeParams(this.rootPath, this.server.initializationOptions),
        Math.max(10_000, this.requestTimeoutMs)
      )
      this.textDocumentSync = extractTextDocumentSync(result)
      this.transport.notify('initialized', {})
      this.initializedAt = Date.now()
    } catch (error) {
      this.initializeFailed = true
      throw error
    }
  }

  private handleServerRequest(message: JsonRpcRequest): void {
    if (message.method === 'workspace/configuration') {
      const count = parseWorkspaceConfigurationItemCount(message.params)
      this.transport.respond(
        message.id,
        Array.from({ length: count }, () => null)
      )
      return
    }
    if (message.method === 'workspace/applyEdit') {
      this.transport.respond(message.id, { applied: false })
      return
    }
    this.transport.respond(message.id, null)
  }

  private handleNotification(message: JsonRpcNotification): void {
    if (message.method !== 'textDocument/publishDiagnostics') {
      return
    }
    const params = parsePublishDiagnosticsParams(message.params)
    if (!params) {
      return
    }
    const filePath = lspUriToPath(params.uri)
    const document = this.documents.get(lspDocumentKey(filePath))
    // An optional version older than the synced text describes an earlier edit.
    if (params.version !== undefined && document && params.version < document.version) {
      return
    }
    this.onDiagnostics?.({
      filePath,
      languageId: this.languageId,
      diagnostics: params.diagnostics
    })
  }
}
