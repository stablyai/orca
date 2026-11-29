import { BrowserWindow } from 'electron'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import type { LspDiagnosticsEvent, LspDocumentContext } from '../../shared/lsp-types'
import { getCanonicalUserDataPath } from '../persistence/loading-store/user-data-path'
import {
  resolveLanguageServerCommand,
  type LanguageServerCommand
} from './language-server-registry'
import type { LspDocumentTracker } from './lsp-document-tracker'
import { LspProcessSession, type LspProcessStats } from './lsp-process-session'

export type SessionKey = string

export type ManagedSession = {
  key: SessionKey
  worktreePath: string
  languageId: string
  connectionId?: string
  runtimeEnvironmentId?: string
  session: LspProcessSession
  idleTimer: ReturnType<typeof setTimeout> | null
}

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
const UNSUPPORTED_HOST_REASON = 'Language servers run only for local workspaces'
const UNSUPPORTED_RUNTIME_REASON = 'LSP is not available for runtime environments yet'

export function sessionKey(args: {
  worktreePath: string
  languageId: string
  connectionId?: string
  runtimeEnvironmentId?: string
}): SessionKey {
  return `${args.connectionId ?? 'local'}\0${args.runtimeEnvironmentId ?? 'default'}\0${args.worktreePath}\0${args.languageId}`
}

export function unsupportedHostReason(args: {
  runtimeEnvironmentId?: string
  connectionId?: string
}): string | null {
  if (args.connectionId) {
    return UNSUPPORTED_HOST_REASON
  }
  return args.runtimeEnvironmentId ? UNSUPPORTED_RUNTIME_REASON : null
}

export function assertLocalHost(args: {
  runtimeEnvironmentId?: string
  connectionId?: string
}): void {
  const reason = unsupportedHostReason(args)
  if (reason) {
    throw new Error(reason)
  }
}

// One index per worktree and language under Orca's data, so a server never writes into the repository.
function workspaceDataDirFor(
  server: LanguageServerCommand,
  args: { worktreePath: string; languageId: string }
): string | undefined {
  if (!server.workspaceDataFlag) {
    return undefined
  }
  const rootHash = createHash('sha256').update(args.worktreePath).digest('hex').slice(0, 16)
  return join(getCanonicalUserDataPath(), 'language-servers', args.languageId, rootHash)
}

function publishDiagnostics(event: LspDiagnosticsEvent): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send('lsp:diagnostics', event)
    }
  }
}

export class LspSessionPool {
  private readonly sessions = new Map<SessionKey, ManagedSession>()
  private readonly pendingSessions = new Map<SessionKey, Promise<ManagedSession>>()
  private disposed = false

  constructor(private readonly documents: LspDocumentTracker) {}

  get(key: SessionKey): ManagedSession | undefined {
    return this.sessions.get(key)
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
      if (entry.session.getOpenDocumentCount() > 0) {
        return
      }
      this.sessions.delete(entry.key)
      void entry.session.dispose()
    }, IDLE_SESSION_TTL_MS)
    entry.idleTimer.unref?.()
  }

  async disposeBroken(entry: ManagedSession): Promise<void> {
    this.sessions.delete(entry.key)
    this.cancelIdleDispose(entry)
    this.clearTrackedDiagnostics(entry.key, entry.connectionId)
    await entry.session.dispose().catch(() => undefined)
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
    this.documents.clear()
    await Promise.allSettled(
      sessions.map(async (entry) => {
        if (entry.idleTimer) {
          clearTimeout(entry.idleTimer)
        }
        await entry.session.dispose()
      })
    )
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
        workspaceDataDir: workspaceDataDirFor(resolved.command, args),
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
