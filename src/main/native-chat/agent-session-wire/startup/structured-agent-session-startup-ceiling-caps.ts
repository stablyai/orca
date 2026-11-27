// Start ceilings below the ordinary one for one intended start, e.g. the start an automatic restart
// continuation's own send causes, so a hung start gives its startup slot back sooner. A cap applies
// to a start registered for that send while it is held; any other start keeps the ordinary ceiling.

export class StructuredAgentSessionStartupCeilingCaps {
  private readonly caps = new Map<string, { ceilingMs: number }>()

  /** Holds `ceilingMs` for the start `startedFor` causes in this session, until released. */
  readonly cap = (sessionId: string, startedFor: string, ceilingMs: number): (() => void) => {
    const key = `${sessionId}\u0000${startedFor}`
    const cap = { ceilingMs }
    this.caps.set(key, cap)
    return () => {
      if (this.caps.get(key) === cap) {
        this.caps.delete(key)
      }
    }
  }

  readonly ceilingFor = (sessionId: string, startedFor: string | undefined): number | undefined =>
    startedFor === undefined
      ? undefined
      : this.caps.get(`${sessionId}\u0000${startedFor}`)?.ceilingMs
}
