import { useContext, useMemo } from 'react'
import { anchorNativeChatTimedRows } from '../../../../../../shared/native-chat/transcript/native-chat-timed-row-anchors'
import { NativeChatInSubagentSheet } from '../../subagents/native-chat-subagent-sheet-context'
import { useNativeChatTranscriptSlots } from '../slots/use-native-chat-transcript-slots'
import type { NativeChatTranscriptSlot } from '../slots/native-chat-transcript-slots'
import {
  nativeChatHidesLiveTurn,
  nativeChatMyConversationSlots
} from './native-chat-bot-conversation-filter'
import { useNativeChatBotConversationView } from './native-chat-bot-conversation-view'

const NO_ANCHORS: ReadonlySet<string> = new Set()

/** Messages that timed rows (a worker's approval receipt) follow, as of the unfiltered transcript,
 *  so filtering never drops or moves those rows. */
function timedRowAnchors(
  slots: readonly NativeChatTranscriptSlot[],
  timedRows: Parameters<typeof useNativeChatTranscriptSlots>[0]['timedRows']
): ReadonlySet<string> {
  if (!timedRows?.length) {
    return NO_ANCHORS
  }
  const dated = slots.flatMap((slot) =>
    slot.kind === 'message'
      ? [slot.message, ...(slot.updates ?? [])].flatMap((message) =>
          message.timestamp === null ? [] : [{ id: message.id, at: message.timestamp }]
        )
      : []
  )
  return new Set(
    anchorNativeChatTimedRows(dated, timedRows).flatMap(([, id]) => (id === null ? [] : [id]))
  )
}

/** The transcript's slots, narrowed to the owner's conversation while a bot chat shows
 *  "My conversation". A subagent sheet keeps every row, and so does Find, which counts hits in the
 *  whole journal and must be able to land on them. */
export function useNativeChatConversationViewSlots(
  input: Parameters<typeof useNativeChatTranscriptSlots>[0]
): ReturnType<typeof useNativeChatTranscriptSlots> {
  const built = useNativeChatTranscriptSlots(input)
  const inSubagentSheet = useContext(NativeChatInSubagentSheet)
  const view = useNativeChatBotConversationView()
  const mine = built.botChat && view === 'mine' && !inSubagentSheet && !built.unfoldedForFind
  const { slots, liveLine } = built
  const liveTurnKey = input.liveTurnKey
  const timedRows = input.timedRows
  const filtered = useMemo(
    () =>
      mine ? nativeChatMyConversationSlots(slots, timedRowAnchors(slots, timedRows)).slots : slots,
    [mine, slots, timedRows]
  )
  const hideLive = mine && liveLine !== null && nativeChatHidesLiveTurn(slots, liveTurnKey)
  return { ...built, slots: filtered, liveLine: hideLive ? null : liveLine }
}
