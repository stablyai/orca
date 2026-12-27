import { memoryJournalMap } from '../in-memory/journal-memory-collections'
import type {
  AgentJournalRenderItem,
  AgentJournalSnapshot
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { JournalInputOrder } from '../input-order/journal-input-order'
import type { JournalReducerState } from './journal-reducer'
import { compareAgentJournalItems } from '../../../../shared/agent-session/journal/agent-session-journal-position'
import { journalInputPresentationMember } from '../input-order/journal-input-obligations'
import { projectJournalStopNote } from '../context-epochs/journal-stop-note-projection'

export function renderJournalStatus(
  state: JournalReducerState,
  owner: JournalInputOrder
): {
  items: AgentJournalSnapshot['items']
  submissions: ReturnType<JournalInputOrder['statusInputs']>
  /** One of `items` by key, from the same state; a reader without it scans `items`. */
  item?: (itemId: string) => AgentJournalRenderItem | null
} {
  const failed = state.queuePauseMarks.latestStop?.settle?.failedOn
  const items = renderJournalItems(state)
  return {
    items,
    submissions: owner.statusInputs(
      state,
      items,
      failed && 'openedAfter' in failed ? failed.openedAfter : undefined
    ),
    item: (itemId) => renderJournalStatusItem(state, itemId)
  }
}

/** One row exactly as `renderJournalStatus` renders it, by key, without rendering the rest. */
export function renderJournalStatusItem(
  state: JournalReducerState,
  itemId: string
): AgentJournalRenderItem | null {
  const item = state.items.get(itemId)
  return item?.itemId === itemId && journalInputPresentationMember(state, itemId)
    ? projectJournalStopNote(item, state.items)
    : null
}

export function renderJournalItems(state: JournalReducerState): AgentJournalSnapshot['items'] {
  // Map insertion order changes on recreation; journal position alone orders the timeline.
  return [...memoryJournalMap(state.items).values()]
    .filter((item) => journalInputPresentationMember(state, item.itemId))
    .map((item) => projectJournalStopNote(item, state.items))
    .sort(compareAgentJournalItems)
}
