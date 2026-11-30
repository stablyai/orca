import type { Session } from './session'

// Sessions that run one program (a sign-in) instead of a shell; they keep no history.
const programSessions = new WeakSet<Session>()

export function markProgramSession(session: Session): void {
  programSessions.add(session)
}

export function isProgramSession(session: Session): boolean {
  return programSessions.has(session)
}
