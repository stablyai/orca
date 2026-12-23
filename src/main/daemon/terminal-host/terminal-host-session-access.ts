import { assertSessionAcceptsInput } from '../sessions/session-idle-handover'
import { TerminalAttachCanceledError } from '../protocol/daemon-errors'
import type { InternalCreateOrAttachOptions } from './terminal-host-agent-session-claim'
import { SessionNotFoundError } from '../protocol/daemon-errors'
import type { Session } from '../sessions/session'

export function getAliveTerminalHostSession(
  sessions: ReadonlyMap<string, Session>,
  sessionId: string
): Session {
  const session = sessions.get(sessionId)
  if (!session || !session.isAlive) {
    throw new SessionNotFoundError(sessionId)
  }
  return session
}

export function getInspectableTerminalHostSession(
  sessions: ReadonlyMap<string, Session>,
  retired: ReadonlyMap<string, { incarnationId: string; expiresAt: number }>,
  sessionId: string,
  expectedIncarnationId?: string
): Session | null {
  const session = sessions.get(sessionId)
  if (
    (!session || !session.isAlive) &&
    !(
      (retired.get(sessionId)?.expiresAt ?? 0) > Date.now() &&
      expectedIncarnationId === retired.get(sessionId)?.incarnationId
    )
  ) {
    throw new SessionNotFoundError(sessionId)
  }
  return session ?? null
}

export function assertTerminalHostCreateAllowed(
  opts: InternalCreateOrAttachOptions,
  creationFenced: boolean,
  existing: Session | undefined
): void {
  if (creationFenced) {
    throw new Error('Terminal host is shutting down')
  }
  if (existing) {
    assertSessionAcceptsInput(existing)
  }
  if (opts.isCanceled?.()) {
    throw new TerminalAttachCanceledError(opts.sessionId)
  }
}
