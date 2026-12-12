import { agentRowStateDecaysAfter } from '../../../src/shared/agent-status/presentation/agent-row-decay-state'

type HomeAgent = Parameters<typeof agentRowStateDecaysAfter>[0]

/** The soonest a bot-home agent that is still fresh will decay. A host-owned, restored, done, or
 *  already-stale row never moves the list by the clock. */
export function earliestBotHomeAgentFreshness(
  rows: readonly { botHome?: boolean; agents?: readonly HomeAgent[] }[],
  now: number
): number | null {
  let earliest: number | null = null
  for (const row of rows) {
    if (row.botHome !== true) {
      continue
    }
    for (const agent of row.agents ?? []) {
      const at = agentRowStateDecaysAfter(agent)
      // `at` is still fresh. Wake on the first stale millisecond.
      const deadline = at === undefined ? undefined : at + 1
      if (deadline === undefined || deadline <= now) {
        continue
      }
      if (earliest === null || deadline < earliest) {
        earliest = deadline
      }
    }
  }
  return earliest
}
