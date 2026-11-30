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
      if (at === undefined || at <= now) {
        continue
      }
      if (earliest === null || at < earliest) {
        earliest = at
      }
    }
  }
  return earliest
}
