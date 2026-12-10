import { realpath } from 'node:fs/promises'
import { extname, basename, isAbsolute } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { LanguageNavigationResult } from '../../shared/language-navigation/language-navigation-contract'
import { throwIfSignalAborted } from '../../shared/concurrency/abort-signal-reason'
import { isWslUncPath } from '../../shared/file-access/wsl-paths'
import { ORCAD_TYPESCRIPT_LANGUAGE_SERVER_ID } from '../../shared/remote-runtime/orcad-distribution/orcad-typescript-plugin-artifacts'
import { normalizeLanguageServerLocations, workspaceDocumentUri } from './language-navigation-paths'
import { asLanguageServerRecord, LanguageServerStdioConnection } from './lsp-stdio-connection'
import { PublishedLanguageDiagnostics, pullLanguageDiagnostics } from './languageServerDiagnostics'
import { LanguageServerWorkspaceWatch } from './lsp-workspace-watch'
import { LanguageServerDocumentSync } from './lsp-document-sync'
import { TypeScriptAutoImports } from './typeScriptAutoImports'
import type { LanguageNavigationServiceQuery } from './language-navigation-service'

const INITIALIZE_TIMEOUT_MS = 10_000
const QUERY_TIMEOUT_MS = 25_000

export type LanguageServerQueryResult =
  | Extract<LanguageNavigationResult, { kind: 'ok' | 'completions' | 'completionEdits' }>
  | { kind: 'diagnostics'; items: Awaited<ReturnType<typeof pullLanguageDiagnostics>> }
  | { kind: 'diagnostics-pending' }

function hasProvider(value: unknown): boolean {
  return value === true || asLanguageServerRecord(value) !== undefined
}

export class LanguageServerSession {
  private readonly documents: LanguageServerDocumentSync
  private readonly watch: LanguageServerWorkspaceWatch
  private readonly connection: LanguageServerStdioConnection
  private readonly folders: { uri: string; name: string }[]
  private autoImports?: TypeScriptAutoImports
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
      await session.initialize(input.provider, signal)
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
    this.publishedDiagnostics = provider.publishesDiagnostics
      ? new PublishedLanguageDiagnostics()
      : undefined
    this.folders = [{ uri: pathToFileURL(root).href, name: basename(root) || root }]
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
    this.documents = new LanguageServerDocumentSync(
      root,
      this.connection,
      this.publishedDiagnostics
    )
  }

  async query(
    input: LanguageNavigationServiceQuery,
    signal: AbortSignal
  ): Promise<LanguageServerQueryResult> {
    const supported = {
      references: this.supportsReferences,
      implementation: this.supportsImplementation,
      definition: this.supportsDefinition,
      completion: this.autoImports,
      completionResolve: this.autoImports,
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
    await this.documents.sync(input, sourceUri, sourceLanguage, signal)
    if (this.autoImports && (input.kind === 'completion' || input.kind === 'completionResolve')) {
      return this.autoImports.query(input, sourceUri, this.documents.get(sourceUri), signal)
    }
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
      return items === undefined ? { kind: 'diagnostics-pending' } : { kind: 'diagnostics', items }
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

  private async initialize(
    provider: LanguageNavigationServiceQuery['provider'],
    signal: AbortSignal
  ): Promise<void> {
    const enableAutoImports = provider.id === ORCAD_TYPESCRIPT_LANGUAGE_SERVER_ID
    const reply = asLanguageServerRecord(
      await this.connection.request(
        'initialize',
        {
          processId: process.pid,
          rootUri: this.folders[0].uri,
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
              completion: enableAutoImports ? TypeScriptAutoImports.clientCapability : undefined,
              ...(this.publishedDiagnostics
                ? { publishDiagnostics: { versionSupport: true } }
                : provider.diagnostics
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
    this.documents.configure(capabilities.textDocumentSync)
    this.supportsReferences = hasProvider(capabilities.referencesProvider)
    this.supportsImplementation = hasProvider(capabilities.implementationProvider)
    this.supportsDefinition = hasProvider(capabilities.definitionProvider)
    this.diagnosticProvider = asLanguageServerRecord(capabilities.diagnosticProvider)
    if (
      enableAutoImports &&
      asLanguageServerRecord(capabilities.completionProvider)?.resolveProvider === true
    ) {
      this.autoImports = new TypeScriptAutoImports(this.connection)
    }
    this.connection.notify('initialized', {})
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
