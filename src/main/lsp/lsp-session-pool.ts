import type { LspDocumentContext } from '../../shared/lsp-types'
import {
  resolveLanguageServerCommand,
  type LanguageServerCommand
} from './language-server-registry'
import type { LspDocumentTracker } from './lsp-document-tracker'
import { LspProcessSession } from './lsp-process-session'
import { describeSessions, type LspServiceStats, type ManagedSession } from './lsp-session-types'
import {
  assertLocalHost,
  publishDiagnostics,
  publishStartupFailure,
  sessionKey,
  unsupportedHostReason,
  workspaceDataDirFor,
  type SessionKey
} from './lsp-session-host'
import { LspStartupFailureTracker, type LspStartupFailure } from './lsp-startup-failure'

export { assertLocalHost, sessionKey, unsupportedHostReason, type SessionKey }
export type { LspServiceStats, ManagedSession }

const IDLE_SESSION_TTL_MS = 60_000

export class LspSessionPool {
  private readonly sessions = new Map<SessionKey, ManagedSession>()
  private readonly pendingSessions = new Map<SessionKey, Promise<ManagedSession>>()
  private readonly initializingSessions = new Set<LspProcessSession>()
  private readonly disposingSessions = new Map<SessionKey, Promise<void>>()
  private readonly startupFailures = new LspStartupFailureTracker()
  private disposed = false
  private authorizeWorkspaceRoot: ((worktreePath: string) => Promise<void>) | null = null

  constructor(private readonly documents: LspDocumentTracker) {}

  /** Main-process check that a renderer-supplied root is a workspace the user opened. */
  setWorkspaceRootAuthorizer(authorize: (worktreePath: string) => Promise<void>): void {
    this.authorizeWorkspaceRoot = authorize
  }

  get(key: SessionKey): ManagedSession | undefined {
    return this.sessions.get(key)
  }

  getStartupFailure(command: string, worktreePath: string): LspStartupFailure | null {
    return this.startupFailures.getActive(command, worktreePath)
  }

  clearStartupFailure(command: string, worktreePath: string): void {
    this.startupFailures.clear(command, worktreePath)
  }

  async getOrCreate(args: LspDocumentContext): Promise<ManagedSession> {
    if (this.disposed) {
      throw new Error('LSP service is shutting down')
    }
    const key = sessionKey(args)
    const existing = this.sessions.get(key)
    if (existing) {
      this.cancelIdleDispose(existing)
      return existing
    }
    const pending = this.pendingSessions.get(key)
    if (pending) {
      return pending
    }
    // Share one creation promise so concurrent pane restores cannot orphan an overwritten process.
    const created = this.createLocalSession(key, args)
    this.pendingSessions.set(key, created)
    try {
      return await created
    } finally {
      if (this.pendingSessions.get(key) === created) {
        this.pendingSessions.delete(key)
      }
    }
  }

  cancelIdleDispose(entry: ManagedSession): void {
    if (entry.idleTimer) {
      clearTimeout(entry.idleTimer)
      entry.idleTimer = null
    }
  }

  scheduleIdleDispose(entry: ManagedSession): void {
    this.cancelIdleDispose(entry)
    // Keep the server warm for quick tab switches, then tear down once no documents remain open.
    entry.idleTimer = setTimeout(() => {
      entry.idleTimer = null
      if (entry.session.getOpenDocumentCount() > 0 || entry.activeRequests > 0) {
        return
      }
      this.sessions.delete(entry.key)
      void this.retireTracked(entry)
    }, IDLE_SESSION_TTL_MS)
    entry.idleTimer.unref?.()
  }

  beginRequest(entry: ManagedSession): void {
    entry.activeRequests++
    this.cancelIdleDispose(entry)
  }

  /** A request can reach a server with no open documents; rearm teardown once it settles. */
  endRequest(entry: ManagedSession): void {
    entry.activeRequests--
    if (
      entry.activeRequests === 0 &&
      this.sessions.get(entry.key) === entry &&
      entry.session.getOpenDocumentCount() === 0
    ) {
      this.scheduleIdleDispose(entry)
    }
  }

  async disposeBroken(entry: ManagedSession): Promise<void> {
    this.cancelIdleDispose(entry)
    // A late failure from a retired session must not evict the replacement stored under its key.
    if (this.sessions.get(entry.key) !== entry) {
      await this.retire(entry)
      return
    }
    this.sessions.delete(entry.key)
    this.clearTrackedDiagnostics(entry.key, entry.connectionId)
    await this.retireTracked(entry)
  }

  getStats(): LspServiceStats {
    return describeSessions(this.sessions.values())
  }

  async disposeAll(): Promise<void> {
    this.disposed = true
    const sessions = Array.from(this.sessions.values())
    const initializing = Array.from(this.initializingSessions)
    const pending = Array.from(this.pendingSessions.values())
    const disposing = Array.from(this.disposingSessions.values())
    this.sessions.clear()
    this.initializingSessions.clear()
    this.pendingSessions.clear()
    this.disposingSessions.clear()
    this.startupFailures.clearAll()
    this.documents.clear()
    await Promise.allSettled([
      ...sessions.map(async (entry) => {
        if (entry.idleTimer) {
          clearTimeout(entry.idleTimer)
        }
        await entry.session.dispose()
      }),
      ...initializing.map((session) => session.dispose()),
      ...disposing,
      ...pending.map(async (promise) => {
        const entry = await promise
        await entry.session.dispose()
      })
    ])
  }

  private async createLocalSession(
    key: SessionKey,
    args: LspDocumentContext
  ): Promise<ManagedSession> {
    if (this.disposed) {
      throw new Error('LSP service is shutting down')
    }
    const pendingDispose = this.disposingSessions.get(key)
    if (pendingDispose) {
      await pendingDispose
    }
    if (this.disposed) {
      throw new Error('LSP service is shutting down')
    }
    await this.authorizeWorkspaceRoot?.(args.worktreePath)
    const resolved = await resolveLanguageServerCommand(args.languageId)
    if (this.disposed) {
      throw new Error('LSP service is shutting down')
    }
    if (!resolved.ok) {
      throw new Error(resolved.reason)
    }
    const activeFailure = this.startupFailures.getActive(
      resolved.command.command,
      args.worktreePath
    )
    if (activeFailure) {
      throw new Error(activeFailure.reason)
    }
    const entry = await this.startSession(key, args, resolved.command)
    this.sessions.set(key, entry)
    try {
      await this.reopenTrackedDocuments(entry)
      if (this.disposed) {
        throw new Error('LSP service is shutting down')
      }
    } catch (error) {
      this.sessions.delete(key)
      await this.retireTracked(entry)
      throw error
    }
    return entry
  }

  private async startSession(
    key: SessionKey,
    args: LspDocumentContext,
    server: LanguageServerCommand
  ): Promise<ManagedSession> {
    const entry: ManagedSession = {
      key,
      worktreePath: args.worktreePath,
      languageId: args.languageId,
      connectionId: args.connectionId,
      runtimeEnvironmentId: args.runtimeEnvironmentId,
      server,
      session: new LspProcessSession({
        rootPath: args.worktreePath,
        languageId: args.languageId,
        server,
        workspaceDataDir: workspaceDataDirFor(server, args),
        connectionId: args.connectionId,
        onDiagnostics: (event) => {
          publishDiagnostics({
            worktreePath: args.worktreePath,
            filePath: event.filePath,
            languageId: event.languageId,
            connectionId: args.connectionId,
            runtimeEnvironmentId: args.runtimeEnvironmentId,
            diagnostics: event.diagnostics
          })
        }
      }),
      idleTimer: null,
      activeRequests: 0
    }
    this.initializingSessions.add(entry.session)
    try {
      await entry.session.initialize()
      if (this.disposed) {
        throw new Error('LSP service is shutting down')
      }
      this.startupFailures.clear(server.command, args.worktreePath)
      return entry
    } catch (error) {
      const blocked = await this.retire(entry)
      if (this.disposed) {
        throw new Error('LSP service is shutting down')
      }
      const failure =
        blocked ?? (await this.startupFailures.recordFromError(server, args.worktreePath, error))
      if (!blocked) {
        this.announceFailure(entry, failure)
      }
      throw new Error(failure.reason)
    } finally {
      this.initializingSessions.delete(entry.session)
    }
  }

  /** Registered before anything yields, so a replacement under the same key waits for the verdict. */
  private retireTracked(entry: ManagedSession): Promise<void> {
    const disposing = this.retire(entry)
      .then(() => undefined)
      .finally(() => {
        if (this.disposingSessions.get(entry.key) === disposing) {
          this.disposingSessions.delete(entry.key)
        }
      })
    this.disposingSessions.set(entry.key, disposing)
    return disposing
  }

  /** An unverified teardown blocks this server for the worktree until a retry, so no replacement
   *  shares workspace data with a process that may have survived. */
  private async retire(entry: ManagedSession): Promise<LspStartupFailure | null> {
    const result = await entry.session.dispose().catch(() => 'unverified')
    if (result !== 'unverified' || this.disposed) {
      return null
    }
    const failure = this.startupFailures.recordUnverifiedTeardown(entry.server, entry.worktreePath)
    this.announceFailure(entry, failure)
    return failure
  }

  private announceFailure(entry: ManagedSession, failure: LspStartupFailure): void {
    console.warn(`[lsp:${entry.languageId}] ${failure.reason}`)
    publishStartupFailure({
      worktreePath: entry.worktreePath,
      languageId: entry.languageId,
      reason: failure.reason,
      failedAt: failure.failedAt,
      connectionId: entry.connectionId,
      runtimeEnvironmentId: entry.runtimeEnvironmentId
    })
  }

  private async reopenTrackedDocuments(entry: ManagedSession): Promise<void> {
    // Request paths omit document content for perf; replay the last synced docs after recreate.
    for (const document of this.documents.list(entry.key)) {
      await entry.session.openDocument(document.filePath, document.languageId, document.content)
    }
  }

  private clearTrackedDiagnostics(key: SessionKey, connectionId?: string): void {
    for (const document of this.documents.list(key)) {
      publishDiagnostics({
        worktreePath: document.worktreePath,
        filePath: document.filePath,
        languageId: document.languageId,
        connectionId,
        runtimeEnvironmentId: document.runtimeEnvironmentId,
        diagnostics: []
      })
    }
  }
}
