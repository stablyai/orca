import type { ForegroundWriteGuard } from '../../../shared/terminal/pty/lifecycle/terminal-foreground-observation'
import { SessionInputClosedError } from '../protocol/daemon-errors'
import type { Session } from './session'
import type { SubprocessHandle } from './session-subprocess-handle'
import type { CreateOrAttachOptions } from '../terminal-host/terminal-host-create-contract'

type SessionInputPath = {
  subprocess: SubprocessHandle
  viewer: CreateOrAttachOptions['streamClient'] | null
}

// Keyed by Session so an exited or replaced generation can never answer for its successor.
const inputPaths = new WeakMap<Session, SessionInputPath>()

/** Watch for a live child whose PTY master stops taking input, and tell its current viewer. */
export function trackSessionInput(
  session: Session,
  subprocess: SubprocessHandle,
  report?: (event: string, details: Record<string, unknown>) => void
): void {
  const path: SessionInputPath = { subprocess, viewer: null }
  inputPaths.set(session, path)
  subprocess.onInputClosed?.((reason) => {
    if (!session.isAlive) {
      return
    }
    try {
      report?.('pty-input-closed', { sessionId: session.sessionId, reason })
    } catch {
      // Diagnostics must never stop the viewer from learning input is gone.
    }
    path.viewer?.onInputClosed?.(session.incarnationId)
  })
}

/** Attach replaces every earlier viewer, so only the latest one is told. */
export function attachSessionInputViewer(
  session: Session,
  viewer: CreateOrAttachOptions['streamClient']
): void {
  const path = inputPaths.get(session)
  if (path) {
    path.viewer = viewer
  }
}

export function isSessionInputClosed(session: Session): boolean {
  return session.isAlive && inputPaths.get(session)?.subprocess.isInputClosed?.() === true
}

/** Dropping bytes a retired master cannot take would let every caller report delivery. */
export function writeSessionInput(session: Session, data: string): void {
  if (isSessionInputClosed(session)) {
    throw new SessionInputClosedError(session.sessionId)
  }
  session.write(data)
  // A native write failure during this call also retires the master.
  if (isSessionInputClosed(session)) {
    throw new SessionInputClosedError(session.sessionId)
  }
}

export function createForegroundWriter(
  sessions: ReadonlyMap<string, Session>,
  authorityGeneration: string
) {
  return async function writeToForeground(
    sessionId: string,
    data: string,
    guard: ForegroundWriteGuard
  ): Promise<boolean> {
    const session = sessions.get(sessionId)
    if (
      !session?.isAlive ||
      guard.authorityGeneration !== authorityGeneration ||
      session.incarnationId !== guard.ptyIncarnationId ||
      session.inputWrites !== guard.guardedInput
    ) {
      return false
    }
    const sample = await session.observeForeground()
    if (
      sample.verdict !== 'observed' ||
      sample.foregroundKind !== 'non-shell' ||
      !sample.foregroundPgid ||
      sample.foregroundPgid !== guard.foregroundPgid ||
      !sample.foregroundLeader ||
      sample.foregroundLeader !== guard.foregroundLeader ||
      !sample.processName ||
      sample.processName !== guard.processName ||
      sessions.get(sessionId) !== session ||
      !session.isAlive ||
      session.isTerminating ||
      session.inputWrites !== guard.guardedInput
    ) {
      return false
    }
    if (isSessionInputClosed(session)) {
      return false
    }
    return session.write(data, guard)
  }
}
