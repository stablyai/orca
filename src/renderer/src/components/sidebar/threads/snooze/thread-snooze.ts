import type { SavedThread, SidebarThread } from '../thread-record'
import { threadAgentStatus } from '../unified/thread-mark'

const asks = (state: string | null | undefined): boolean =>
  state === 'waiting' || state === 'blocked'

const noAttention = { snoozedOver: undefined, snoozedFault: undefined }

// A failed lead and a child waiting for input can share a row. Track both independently.
export function snoozeBaseline(thread: SidebarThread) {
  const entry = thread.currentAgentEntry ?? thread.paneEntry ?? thread.latestEvent?.entry
  const status = threadAgentStatus(thread)
  const question = asks(thread.currentAgentState) || asks(status)
  const fault = status === 'failed' || status === 'unconfirmed'
  if (!question && !fault) {
    return noAttention
  }
  const started = entry?.stateStartedAt ?? thread.latestTimestamp
  return {
    snoozedOver: question ? started : undefined,
    snoozedFault: fault
      ? (entry?.turnEndedAt ?? entry?.mainAgent?.stateStartedAt ?? started)
      : undefined
  }
}

/** A subagent that waits for the user would wake it at once. */
export function canSnooze(thread: SidebarThread): boolean {
  // An approval may arrive before its worker pane, leaving an empty list.
  return thread.waitingWorkers === undefined
}

/** A new question or fault ends a snooze early; finished work never does. */
export function needsUserSince(thread: SidebarThread, record: SavedThread): boolean {
  if (!canSnooze(thread)) {
    return true
  }
  const { snoozedOver: question, snoozedFault: fault } = snoozeBaseline(thread)
  // Compared for equality, because another computer's clock can differ from this one's.
  return (
    (question !== undefined && question !== record.snoozedOver) ||
    (fault !== undefined && fault !== record.snoozedFault)
  )
}
