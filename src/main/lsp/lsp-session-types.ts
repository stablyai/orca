import type { LanguageServerCommand } from './language-server-registry'
import type { LspProcessSession, LspProcessStats } from './lsp-process-session'
import type { SessionKey } from './lsp-session-host'

export type ManagedSession = {
  key: SessionKey
  worktreePath: string
  languageId: string
  connectionId?: string
  runtimeEnvironmentId?: string
  server: LanguageServerCommand
  session: LspProcessSession
  idleTimer: ReturnType<typeof setTimeout> | null
  activeRequests: number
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

export function describeSessions(sessions: Iterable<ManagedSession>): LspServiceStats {
  const list = Array.from(sessions)
  return {
    activeSessions: list.length,
    sessions: list.map((entry) => ({
      key: entry.key,
      worktreePath: entry.worktreePath,
      languageId: entry.languageId,
      connectionId: entry.connectionId,
      runtimeEnvironmentId: entry.runtimeEnvironmentId,
      ...entry.session.getStats()
    }))
  }
}
