import type { AgentStatusEntry } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import { sameAgentStatusSessionOwner } from '../../../../../../shared/agent-status/identity/agent-status-terminal-owner'
import { CHAT_PANE_ADDRESS_PREFIX } from '../../../../../../shared/agent-session/view/chat-pane-address'
import {
  isCoordinatorOnlyNews,
  reportsToCoordinator,
  withApprovalTitle
} from '../../../../../../shared/orchestration/workers/dispatched-worker-attention'
import { recordDraft, type RecordDraft } from '../../../record-transitions/keyed-record-transitions'
import type { AppState } from '../../../types'
import { latestAgentTurnTimestamp } from '../../ui/ui-slice-agent-notification-acknowledgement'
import type { AgentStatusChange } from '../contracts/agent-status-contract'
import { readWebChatMark } from '../structured-sessions/chat-read-mark-aliases'

export type WorkerSettlement = { previous: AgentStatusEntry; stateStartedAt: number }

function isWorkerSettlement(
  previous: AgentStatusEntry | undefined,
  current: AgentStatusEntry
): boolean {
  const prior = previous?.orchestration
  const dispatch = current.orchestration
  if (
    !previous ||
    previous.state === 'done' ||
    current.state !== 'done' ||
    !prior ||
    !dispatch ||
    prior.dispatchId !== dispatch.dispatchId ||
    prior.taskId !== dispatch.taskId ||
    !sameAgentStatusSessionOwner(previous, current) ||
    previous.restoredUnconfirmed ||
    current.restoredUnconfirmed ||
    current.sessionBoundary ||
    !reportsToCoordinator(prior)
  ) {
    return false
  }
  const state = current.paneKey.startsWith(CHAT_PANE_ADDRESS_PREFIX)
    ? current.state
    : withApprovalTitle(current.state, current.terminalTitle)
  return isCoordinatorOnlyNews(state, () => dispatch)
}

/** Stamp only observed settlements. Replaying a done snapshot must preserve Mark Unread. */
export function withWorkerCompletionReads(
  before: AppState,
  patch: Partial<AppState>,
  changes: readonly AgentStatusChange[],
  settled?: ReadonlyMap<string, WorkerSettlement>
): Partial<AppState> {
  const stamps = patch.acknowledgedAgentsByPaneKey ?? before.acknowledgedAgentsByPaneKey
  const manual = patch.manuallyUnreadTurnsByPaneKey ?? before.manuallyUnreadTurnsByPaneKey
  let draft: RecordDraft<number> | undefined
  for (const { paneKey, previous, current } of changes) {
    if (current?.state !== 'done' || !current.orchestration) {
      continue
    }
    const turn = settled?.get(paneKey)
    const predecessor = turn?.stateStartedAt === current.stateStartedAt ? turn.previous : previous
    if (!isWorkerSettlement(predecessor, current)) {
      continue
    }
    const through = latestAgentTurnTimestamp(current)
    if (
      (stamps[paneKey] ?? 0) >= through ||
      readWebChatMark(
        { manuallyUnreadTurnsByPaneKey: manual },
        'manuallyUnreadTurnsByPaneKey',
        paneKey,
        current.stateStartedAt
      ) !== undefined
    ) {
      continue
    }
    draft ??= recordDraft(stamps)
    draft.set(paneKey, through)
  }
  return draft ? { ...patch, acknowledgedAgentsByPaneKey: draft.finish() } : patch
}
