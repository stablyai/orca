import type { AgentStatusEntry } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import { agentSubagentsEqual } from '../../../../../../shared/agent-status/contracts/agent-status-subagent-snapshot'
import { agentChildWorkViewsEqual } from '../../../../../../shared/agent-status/child-work/agent-status-child-work-view-wire'
import type { AgentStatusPayload } from '../contracts/agent-status-contract'

/** Reuse equal child arrays for derived-row identity; children are host views, subagents the legacy roster. */
export function liveEntryChildFields(
  existing: AgentStatusEntry | undefined,
  payload: AgentStatusPayload
): Pick<AgentStatusEntry, 'subagents' | 'children' | 'legacyBackgroundActivity'> {
  return {
    subagents: agentSubagentsEqual(existing?.subagents, payload.subagents)
      ? existing?.subagents
      : payload.subagents,
    ...(payload.legacyBackgroundActivity !== undefined
      ? { legacyBackgroundActivity: payload.legacyBackgroundActivity }
      : {}),
    ...(payload.children
      ? {
          children: agentChildWorkViewsEqual(existing?.children, payload.children)
            ? existing?.children
            : payload.children
        }
      : {})
  }
}
