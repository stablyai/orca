import type { AgentSubjectReadIntent } from '@/attention/agent-subject-read-actions'
import { useAppStore } from '@/store/index'

export type DashboardAgentRead = {
  paneKey: string
  /** The card's `stateChangedAt`; omit it to read whatever state is live. */
  shownStateAt?: number
}

/** A board can lag the store, so a read that names its shown state skips panes that have moved on since. */
export function acknowledgeDashboardAgents(
  reads: readonly DashboardAgentRead[],
  intent: AgentSubjectReadIntent
): void {
  const state = useAppStore.getState()
  const paneKeys = reads
    .filter(
      ({ paneKey, shownStateAt }) =>
        shownStateAt === undefined ||
        (state.agentStatusByPaneKey.get(paneKey)?.stateStartedAt ?? 0) <= shownStateAt
    )
    .map(({ paneKey }) => paneKey)
  if (paneKeys.length > 0) {
    state.acknowledgeAgents(paneKeys, undefined, intent)
  }
}
