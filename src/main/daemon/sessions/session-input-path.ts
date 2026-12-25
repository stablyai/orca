import { SessionInputClosedError, SessionNotFoundError } from '../protocol/daemon-errors'
import type { Session } from './session'
import type { SubprocessHandle } from './session-subprocess-handle'
import { errorMessage } from '../../../shared/errors/error-message'
import type { CreateOrAttachOptions } from '../terminal-host/terminal-host-create-contract'

type SessionInputPath = {
  subprocess: SubprocessHandle
  viewer: CreateOrAttachOptions['streamClient'] | null
}

type SessionInputOwner = Pick<Session, 'isAlive' | 'sessionId'>

// Keyed by Session so an exited or replaced generation can never answer for its successor.
const inputPaths = new WeakMap<SessionInputOwner, SessionInputPath>()

/** Watch for a live child whose PTY master stops taking input, and tell its current viewer. */
export function trackSessionInput(
  session: Session,
  subprocess: SubprocessHandle,
  report?: (event: string, details: Record<string, unknown>) => void
): void {
  const path: SessionInputPath = { subprocess, viewer: null }
  inputPaths.set(session, path)
  subprocess.onInputClosed?.((reason, error) => {
    if (!session.isAlive) {
      return
    }
    try {
      report?.('pty-input-closed', {
        sessionId: session.sessionId,
        reason,
        ...(error === undefined ? {} : { error: errorMessage(error) })
      })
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

export function isSessionInputClosed(session: SessionInputOwner): boolean {
  return session.isAlive && inputPaths.get(session)?.subprocess.isInputClosed?.() === true
}

export function assertSessionInputOpen(session: SessionInputOwner): void {
  if (!session.isAlive) {
    throw new SessionNotFoundError(session.sessionId)
  }
  if (isSessionInputClosed(session)) {
    throw new SessionInputClosedError(session.sessionId)
  }
}

/** Dropping bytes a retired master cannot take would let every caller report delivery. */
export function writeSessionInput(session: Session, data: string): void {
  assertSessionInputOpen(session)
  session.write(data)
  // A native write failure during this call also retires the master.
  assertSessionInputOpen(session)
}
