import { useContext, useMemo } from 'react'
import { useNativeChatWorkers } from '../../native-chat-workers-context'
import { anchorNativeChatTimedRows } from '#shared/native-chat/transcript/native-chat-timed-row-anchors'
import { NativeChatInSubagentSheet } from '../../subagents/native-chat-subagent-sheet-context'
import { useNativeChatTranscriptSlots } from '../slots/use-native-chat-transcript-slots'
import { timedSlotMessages } from '../slots/native-chat-timed-slot-messages'
import type { NativeChatTranscriptSlot } from '../slots/native-chat-transcript-slots'
import { nativeChatMyConversationSlots } from './native-chat-bot-conversation-filter'
import { splitNativeChatSlotsWaitingBehindLiveTurn } from '../slots/native-chat-transcript-slot-selection'
import { useNativeChatBotConversationView } from './native-chat-bot-conversation-view'

/** The inputs `NativeChatMessageList` splits messages waiting behind the live turn with. */
export type NativeChatWaitingSplitInput = {
  journalItems: Parameters<typeof splitNativeChatSlotsWaitingBehindLiveTurn>[1]
  stopping: boolean
  journalSubmissions: Parameters<typeof splitNativeChatSlotsWaitingBehindLiveTurn>[3]
  host: Parameters<typeof splitNativeChatSlotsWaitingBehindLiveTurn>[4]
}

const NO_ANCHORS: ReadonlySet<string> = new Set()

/** Messages that timed rows (a worker's approval receipt) follow, as of the unfiltered transcript,
 *  so filtering never drops or moves those rows. Once messages waiting behind the live turn move
 *  out, this is the transcript as drawn. */
function timedRowAnchors(
  slots: readonly NativeChatTranscriptSlot[],
  timedRows: Parameters<typeof useNativeChatTranscriptSlots>[0]['timedRows']
): ReadonlySet<string> {
  if (!timedRows?.length) {
    return NO_ANCHORS
  }
  return new Set(
    anchorNativeChatTimedRows(timedSlotMessages(slots), timedRows).flatMap(([, id]) =>
      id === null ? [] : [id]
    )
  )
}

/** The transcript's slots, narrowed to the owner's conversation while a bot chat shows
 *  "My conversation". A subagent sheet keeps every row, and so does Find, which counts hits in the
 *  whole journal and must be able to land on them. */
export function useNativeChatConversationViewSlots(
  input: Parameters<typeof useNativeChatTranscriptSlots>[0],
  /** How the list moves messages waiting behind the live turn out, so the anchors My conversation
   *  protects are the ones the drawn transcript places receipts on. */
  waitingSplit?: NativeChatWaitingSplitInput
): ReturnType<typeof useNativeChatTranscriptSlots> & {
  /** False when My conversation hid every dated message of a transcript that has some, so a timed
   *  row older than those messages keeps waiting for its history instead of drawing at the end. */
  timedRowsUnplacedWhenUndated: boolean
} {
  const built = useNativeChatTranscriptSlots(input)
  const inSubagentSheet = useContext(NativeChatInSubagentSheet)
  const view = useNativeChatBotConversationView()
  const mine = built.botChat && view === 'mine' && !inSubagentSheet && !built.unfoldedForFind
  const { slots, liveLine } = built
  const liveTurnKey = input.liveTurnKey
  const timedRows = input.timedRows
  const workers = useNativeChatWorkers()
  const anchorSlots = useMemo(
    () =>
      mine && waitingSplit
        ? splitNativeChatSlotsWaitingBehindLiveTurn(
            slots,
            waitingSplit.journalItems,
            waitingSplit.stopping,
            waitingSplit.journalSubmissions,
            waitingSplit.host
          ).slots
        : slots,
    [mine, slots, waitingSplit]
  )
  const myView = useMemo(
    () =>
      mine
        ? nativeChatMyConversationSlots(slots, timedRowAnchors(anchorSlots, timedRows), workers)
        : null,
    [mine, slots, anchorSlots, timedRows, workers]
  )
  const filtered = myView?.slots ?? slots
  // The filter's own hidden turns, so a live turn whose opener a fold moved into an earlier turn's
  // slot loses its live line too.
  const hideLive =
    myView !== null &&
    liveLine !== null &&
    liveTurnKey !== undefined &&
    myView.hiddenTurnKeys.has(liveTurnKey)
  const unfilteredHasDatedMessage = useMemo(
    () =>
      slots.some(
        (slot) =>
          slot.kind === 'message' &&
          slot.message.timestamp !== null &&
          slot.message.timestamp !== undefined
      ),
    [slots]
  )
  return {
    ...built,
    slots: filtered,
    liveLine: hideLive ? null : liveLine,
    // Only My conversation can hide every dated message; other views keep drawing such rows at the end.
    timedRowsUnplacedWhenUndated: !(myView !== null && unfilteredHasDatedMessage)
  }
}
