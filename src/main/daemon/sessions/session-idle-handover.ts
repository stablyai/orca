import type { Session } from './session'
import type { SessionProcessInspection } from './session-process-inspection'

const reservations = new WeakMap<SessionProcessInspection, symbol>()

export function reserveSessionIdleHandover(session: Session): symbol | null {
  if (
    reservations.has(session) ||
    !session.isAlive ||
    session.isTerminating ||
    session.hasAttachedClients ||
    session.startupInputQueued()
  ) {
    return null
  }
  const token = Symbol('idle-handover')
  reservations.set(session, token)
  return token
}

export function assertSessionAcceptsInput(session: SessionProcessInspection): void {
  if (reservations.has(session)) {
    throw new Error('agent_session_handover_in_progress')
  }
}

export function ownsSessionIdleHandover(session: SessionProcessInspection, token: symbol): boolean {
  return reservations.get(session) === token
}

export function releaseSessionIdleHandover(session: Session, token: symbol): void {
  if (ownsSessionIdleHandover(session, token)) {
    reservations.delete(session)
  }
}
