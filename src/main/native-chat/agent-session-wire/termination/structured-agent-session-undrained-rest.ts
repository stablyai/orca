import type { StructuredAgentSessionEndedChild } from '../host/structured-agent-session-host-types'

/** An exit whose journal tail failed to drain is no clean stop: its ended child keeps no rest, so a
 *  release retry records none either. */
export function forgetUndrainedRest(
  session: { lastEndedChild?: StructuredAgentSessionEndedChild },
  drained: boolean
): void {
  if (!drained && session.lastEndedChild?.rested) {
    const { rested: _undrained, ...ended } = session.lastEndedChild
    session.lastEndedChild = ended
  }
}
