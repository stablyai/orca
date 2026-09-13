/* eslint-disable max-lines -- Why: one service owns session creation, document tracking and crash recovery; splitting them would hide their shared invariants. */
import { BrowserWindow } from 'electron'
import type {
  LspCompletionResult,
  LspDiagnosticsEvent,
  LspDocumentChange,
  LspDocumentContext,
  LspHover,
  LspLocation,
  LspReferenceRequestContext,
  LspRequestContext,
  LspServerStatus
} from '../../shared/lsp-types'
import { resolveLanguageServerCommand } from './language-server-registry'
import { LspProcessSession, type LspProcessStats } from './lsp-process-session'

type SessionKey = string

type ManagedSession = {
  key: SessionKey
  worktreePath: string
  languageId: string
  connectionId?: string
  runtimeEnvironmentId?: string
  session: LspProcessSession
  idleTimer: ReturnType<typeof setTimeout> | null
}

type TrackedDocument = LspDocumentContext & { documentIds: Set<string> }

export type LspServiceStats = {
  activeSessions: number
  sessions: ({
    key: string
    worktreePath: string
    languageId: string
    connectionId?: string
    runtimeEnvironmentId?: string
  } & LspProcessStats)[]
}

const IDLE_SESSION_TTL_MS = 60_000

function sessionKey(args: {
  worktreePath: string
  languageId: string
  connectionId?: string
  runtimeEnvironmentId?: string
}): string {
  return `${args.connectionId ?? 'local'}\0${args.runtimeEnvironmentId ?? 'default'}\0${args.worktreePath}\0${args.languageId}`
}

const UNSUPPORTED_HOST_REASON = 'Language servers run only for local workspaces'
const UNSUPPORTED_RUNTIME_REASON = 'LSP is not available for runtime environments yet'

function unsupportedHostReason(args: {
  runtimeEnvironmentId?: string
  connectionId?: string
}): string | null {
  if (args.connectionId) {
    return UNSUPPORTED_HOST_REASON
  }
  return args.runtimeEnvironmentId ? UNSUPPORTED_RUNTIME_REASON : null
}

function assertLocalHost(args: { runtimeEnvironmentId?: string; connectionId?: string }): void {
  const reason = unsupportedHostReason(args)
  if (reason) {
    throw new Error(reason)
  }
}

function documentReferenceId(args: { filePath: string; documentId?: string }): string {
  return args.documentId ?? `legacy:${args.filePath}`
}

function publishDiagnostics(event: LspDiagnosticsEvent): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send('lsp:diagnostics', event)
    }
  }
}

export class LspService {
  private sessions = new Map<SessionKey, ManagedSession>()
  private pendingSessions = new Map<SessionKey, Promise<ManagedSession>>()
  private openDocuments = new Map<SessionKey, Map<string, TrackedDocument>>()
  private disposed = false

  async getStatus(args: {
    worktreePath: string
    languageId: string
    connectionId?: string
    runtimeEnvironmentId?: string
  }): Promise<LspServerStatus> {
    const unsupported = unsupportedHostReason(args)
    if (unsupported) {
      return { state: 'unavailable', languageId: args.languageId, reason: unsupported }
    }
    const resolved = await resolveLanguageServerCommand(args.languageId)
    if (!resolved.ok) {
      return { state: 'unavailable', languageId: args.languageId, reason: resolved.reason }
    }
    return {
      state: 'available',
      languageId: args.languageId,
      command: [resolved.command.command, ...resolved.command.args].join(' ')
    }
  }

  async openDocument(args: LspDocumentContext): Promise<LspServerStatus> {
    assertLocalHost(args)
    const key = sessionKey(args)
    const wasTracked = this.openDocuments.get(key)?.has(args.filePath) ?? false
    const session = await this.getOrCreateLocalSession(args)
    try {
      await (wasTracked
        ? session.session.changeDocument(args.filePath, args.content)
        : session.session.openDocument(args.filePath, args.languageId, args.content))
      this.trackOpenDocument(args)
    } catch (error) {
      await this.disposeBrokenSession(session)
      throw error
    }
    return {
      state: 'available',
      languageId: args.languageId
    }
  }

  async changeDocument(args: LspDocumentChange): Promise<void> {
    assertLocalHost(args)
    const tracked = this.updateTrackedDocument(args)
    const existing = this.sessions.get(sessionKey(args))
    if (!existing) {
      if (tracked) {
        const recreated = await this.getOrCreateLocalSession(tracked)
        await recreated.session.changeDocument(args.filePath, args.content)
      }
      return
    }
    this.cancelIdleDispose(existing)
    try {
      await existing.session.changeDocument(args.filePath, args.content)
    } catch (error) {
      await this.disposeBrokenSession(existing)
      if (!tracked) {
        throw error
      }
      const recreated = await this.getOrCreateLocalSession(tracked)
      try {
        await recreated.session.changeDocument(args.filePath, args.content)
      } catch (retryError) {
        await this.disposeBrokenSession(recreated)
        throw retryError
      }
    }
  }

  async closeDocument(args: Omit<LspDocumentChange, 'content'>): Promise<void> {
    assertLocalHost(args)
    const key = sessionKey(args)
    const shouldCloseDocument = this.releaseOpenDocument(key, args)
    if (!shouldCloseDocument) {
      return
    }
    const existing = this.sessions.get(key)
    if (!existing) {
      return
    }
    try {
      await existing.session.closeDocument(args.filePath)
    } catch (error) {
      await this.disposeBrokenSession(existing)
      throw error
    }
    if (existing.session.getOpenDocumentCount() === 0) {
      this.scheduleIdleDispose(existing)
    }
  }

  async completion(args: LspRequestContext): Promise<LspCompletionResult | null> {
    assertLocalHost(args)
    const session = await this.getOrCreateLocalSession({
      ...args,
      worktreeId: args.worktreeId,
      content: args.content ?? ''
    })
    try {
      return await session.session.completion(args.filePath, args.position, args.content)
    } catch {
      await this.disposeBrokenSession(session)
      return await this.retryLocalRequest(args, (entry) =>
        entry.session.completion(args.filePath, args.position, args.content)
      )
    }
  }

  async hover(args: LspRequestContext): Promise<LspHover | null> {
    assertLocalHost(args)
    const session = await this.getOrCreateLocalSession({
      ...args,
      worktreeId: args.worktreeId,
      content: args.content ?? ''
    })
    try {
      return await session.session.hover(args.filePath, args.position, args.content)
    } catch {
      await this.disposeBrokenSession(session)
      return await this.retryLocalRequest(args, (entry) =>
        entry.session.hover(args.filePath, args.position, args.content)
      )
    }
  }

  async definition(args: LspRequestContext): Promise<LspLocation[]> {
    assertLocalHost(args)
    const session = await this.getOrCreateLocalSession({
      ...args,
      worktreeId: args.worktreeId,
      content: args.content ?? ''
    })
    try {
      return await session.session.definition(args.filePath, args.position, args.content)
    } catch {
      await this.disposeBrokenSession(session)
      return await this.retryLocalRequest(args, (entry) =>
        entry.session.definition(args.filePath, args.position, args.content)
      )
    }
  }

  async references(args: LspReferenceRequestContext): Promise<LspLocation[]> {
    assertLocalHost(args)
    const session = await this.getOrCreateLocalSession({
      ...args,
      worktreeId: args.worktreeId,
      content: args.content ?? ''
    })
    try {
      return await session.session.references(
        args.filePath,
        args.position,
        args.includeDeclaration,
        args.content
      )
    } catch {
      await this.disposeBrokenSession(session)
      return await this.retryLocalRequest(args, (entry) =>
        entry.session.references(
          args.filePath,
          args.position,
          args.includeDeclaration,
          args.content
        )
      )
    }
  }

  getStats(): LspServiceStats {
    return {
      activeSessions: this.sessions.size,
      sessions: Array.from(this.sessions.values()).map((entry) => ({
        key: entry.key,
        worktreePath: entry.worktreePath,
        languageId: entry.languageId,
        connectionId: entry.connectionId,
        runtimeEnvironmentId: entry.runtimeEnvironmentId,
        ...entry.session.getStats()
      }))
    }
  }

  async disposeAll(): Promise<void> {
    this.disposed = true
    const sessions = Array.from(this.sessions.values())
    this.sessions.clear()
    this.pendingSessions.clear()
    this.openDocuments.clear()
    await Promise.all(
      sessions.map(async (entry) => {
        if (entry.idleTimer) {
          clearTimeout(entry.idleTimer)
        }
        await entry.session.dispose()
      })
    )
  }

  private trackOpenDocument(args: LspDocumentContext): void {
    const key = sessionKey(args)
    const documents = this.openDocuments.get(key) ?? new Map<string, TrackedDocument>()
    const existing = documents.get(args.filePath)
    const documentIds = existing?.documentIds ?? new Set<string>()
    documentIds.add(documentReferenceId(args))
    documents.set(args.filePath, {
      ...args,
      documentIds
    })
    this.openDocuments.set(key, documents)
  }

  private updateTrackedDocument(args: LspDocumentChange): TrackedDocument | undefined {
    const documents = this.openDocuments.get(sessionKey(args))
    const tracked = documents?.get(args.filePath)
    if (!tracked) {
      return undefined
    }
    tracked.content = args.content
    return tracked
  }

  private releaseOpenDocument(
    key: SessionKey,
    args: { filePath: string; documentId?: string }
  ): boolean {
    const documents = this.openDocuments.get(key)
    if (!documents) {
      return true
    }
    const tracked = documents.get(args.filePath)
    if (!tracked) {
      return true
    }
    tracked.documentIds.delete(documentReferenceId(args))
    if (tracked.documentIds.size > 0) {
      return false
    }
    documents.delete(args.filePath)
    if (documents.size === 0) {
      this.openDocuments.delete(key)
    }
    return true
  }

  private clearTrackedDiagnostics(key: SessionKey, connectionId?: string): void {
    const documents = this.openDocuments.get(key)
    if (!documents) {
      return
    }
    for (const document of documents.values()) {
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

  private async retryLocalRequest<T>(
    args: LspRequestContext,
    request: (entry: ManagedSession) => Promise<T>
  ): Promise<T> {
    const retried = await this.getOrCreateLocalSession({
      ...args,
      worktreeId: args.worktreeId,
      content: args.content ?? ''
    })
    try {
      return await request(retried)
    } catch (error) {
      await this.disposeBrokenSession(retried)
      throw error
    }
  }

  private async getOrCreateLocalSession(args: LspDocumentContext): Promise<ManagedSession> {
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
    // Why: restoring split panes can open same-language files concurrently.
    // Share one creation promise so command discovery cannot orphan an
    // overwritten language-server process for the same session key.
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

  private async createLocalSession(
    key: SessionKey,
    args: LspDocumentContext
  ): Promise<ManagedSession> {
    if (this.disposed) {
      throw new Error('LSP service is shutting down')
    }
    const resolved = await resolveLanguageServerCommand(args.languageId)
    if (this.disposed) {
      throw new Error('LSP service is shutting down')
    }
    if (!resolved.ok) {
      throw new Error(resolved.reason)
    }
    const entry: ManagedSession = {
      key,
      worktreePath: args.worktreePath,
      languageId: args.languageId,
      connectionId: args.connectionId,
      runtimeEnvironmentId: args.runtimeEnvironmentId,
      session: new LspProcessSession({
        rootPath: args.worktreePath,
        languageId: args.languageId,
        server: resolved.command,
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
      idleTimer: null
    }
    this.sessions.set(key, entry)
    try {
      await this.reopenTrackedDocuments(entry)
      if (this.disposed) {
        throw new Error('LSP service is shutting down')
      }
    } catch (error) {
      this.sessions.delete(key)
      await entry.session.dispose().catch(() => undefined)
      throw error
    }
    return entry
  }

  private async reopenTrackedDocuments(entry: ManagedSession): Promise<void> {
    const documents = this.openDocuments.get(entry.key)
    if (!documents) {
      return
    }
    // Why: request paths intentionally omit document content for perf. If a
    // language-server process is recreated, replay the last synced open docs.
    for (const document of documents.values()) {
      await entry.session.openDocument(document.filePath, document.languageId, document.content)
    }
  }

  private cancelIdleDispose(entry: ManagedSession): void {
    if (entry.idleTimer) {
      clearTimeout(entry.idleTimer)
      entry.idleTimer = null
    }
  }

  private scheduleIdleDispose(entry: ManagedSession): void {
    this.cancelIdleDispose(entry)
    // Why: language servers hold project indexes and file handles. Keep the
    // server warm for quick tab switches, then tear it down once Orca has no
    // open documents for that worktree/language.
    entry.idleTimer = setTimeout(() => {
      if (entry.session.getOpenDocumentCount() > 0) {
        return
      }
      this.sessions.delete(entry.key)
      void entry.session.dispose()
    }, IDLE_SESSION_TTL_MS)
    entry.idleTimer.unref?.()
  }

  private async disposeBrokenSession(entry: ManagedSession): Promise<void> {
    this.sessions.delete(entry.key)
    if (entry.idleTimer) {
      clearTimeout(entry.idleTimer)
      entry.idleTimer = null
    }
    this.clearTrackedDiagnostics(entry.key, entry.connectionId)
    await entry.session.dispose().catch(() => undefined)
  }
}

export const lspService = new LspService()
