import type { AgentJournalRenderItem } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { NativeChatSubagentRow } from '../../../../../../shared/native-chat/transcript/native-chat-transcript-projection'
import { nativeChatSlotKeyAt } from '../../conversation/slots/native-chat-transcript-slot-selection'
import type { NativeChatTranscriptSlot } from '../../conversation/slots/native-chat-transcript-slots'

/** A waiting message's drawn row: those rows sit after the window, unindexed. */
export function waitingRowOf(
  container: HTMLElement | null,
  waitingSlots: readonly NativeChatTranscriptSlot[],
  messageId: string
): HTMLElement | null {
  const index = waitingSlots.findIndex(
    (_, at) => nativeChatSlotKeyAt(waitingSlots, at) === messageId
  )
  return index === -1
    ? null
    : (container?.querySelector<HTMLElement>(`[data-native-chat-waiting-index="${index}"]`) ?? null)
}

export function sequenceOfSlot(
  slot: NativeChatTranscriptSlot | undefined,
  subagentRows: ReadonlyMap<string, readonly NativeChatSubagentRow[]>,
  journalItems: readonly AgentJournalRenderItem[] | undefined
): number | undefined {
  if (!slot) {
    return undefined
  }
  const message =
    slot.kind === 'subagent' ? subagentRows.get(slot.agentId)?.[0]?.message : slot.message
  if (!message) {
    return undefined
  }
  return (
    message.journalPosition?.sequence ??
    journalItems?.find((item) => item.itemId === message.id)?.sequence
  )
}
