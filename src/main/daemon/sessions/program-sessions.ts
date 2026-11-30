// Sessions that run one program (a sign-in) instead of a shell; they keep no history.
const programSessions = new WeakSet<object>()

export function markProgramSession(session: object): void {
  programSessions.add(session)
}

export function isProgramSession(session: object): boolean {
  return programSessions.has(session)
}
