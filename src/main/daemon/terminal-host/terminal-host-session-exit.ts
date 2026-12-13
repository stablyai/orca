import {
  pruneRetiredPtyIncarnations,
  type RetiredPtyIncarnation
} from '../../../shared/terminal/pty/lifecycle/retired-pty-incarnations'
import type { Session } from '../sessions/session'
import { sessionExitCauseLogFields } from '../observability/session-exit-log-fields'

const REMOTE_FOREGROUND_TOMBSTONE_RETENTION_MS = 2_000

type ExitLogSession = Pick<
  Session,
  'hasAttachedClients' | 'exitCode' | 'exitCause' | 'incarnationId' | 'wslDistro' | 'terminalHandle'
>

/** Logs `session-exited` when no attached stream client heard the exit. */
export function logUnattachedSessionExit(
  sessionId: string,
  session: ExitLogSession,
  log: ((event: string, details: Record<string, unknown>) => void) | undefined
): void {
  if (!session.hasAttachedClients) {
    log?.('session-exited', {
      sessionId,
      ...(session.terminalHandle ? { terminalHandle: session.terminalHandle } : {}),
      code: session.exitCode ?? 0,
      ...sessionExitCauseLogFields(session.exitCause),
      attached: false,
      ...(session.wslDistro ? { wslBridge: true } : {})
    })
  }
}

/** What the host keeps of a session as it exits, before the session is reaped. */
export function recordTerminalHostSessionExit(
  sessionId: string,
  session: ExitLogSession | undefined,
  retiredIncarnations: Map<string, RetiredPtyIncarnation>,
  log: ((event: string, details: Record<string, unknown>) => void) | undefined
): void {
  if (!session) {
    return
  }
  // An attached client logs `session-exited` when it hears the exit; one no client heard (a pane not
  // reopened since a relaunch, whose distro then stopped) would otherwise leave daemon.log no line.
  logUnattachedSessionExit(sessionId, session, log)
  pruneRetiredPtyIncarnations(retiredIncarnations)
  retiredIncarnations.set(sessionId, {
    incarnationId: session.incarnationId,
    code: session.exitCode ?? 0,
    expiresAt: Date.now() + REMOTE_FOREGROUND_TOMBSTONE_RETENTION_MS
  })
}
