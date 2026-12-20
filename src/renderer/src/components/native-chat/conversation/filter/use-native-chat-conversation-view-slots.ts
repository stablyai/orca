import { useContext, useMemo } from 'react'
import { NativeChatInSubagentSheet } from '../../subagents/native-chat-subagent-sheet-context'
import { useNativeChatTranscriptSlots } from '../slots/use-native-chat-transcript-slots'
import {
  nativeChatHidesLiveTurn,
  nativeChatMyConversationSlots
} from './native-chat-bot-conversation-filter'
import { useNativeChatBotConversationView } from './native-chat-bot-conversation-view'

/** The transcript's slots, narrowed to the owner's conversation while a bot chat shows
 *  "My conversation". A subagent sheet keeps every row. */
export function useNativeChatConversationViewSlots(
  input: Parameters<typeof useNativeChatTranscriptSlots>[0]
): ReturnType<typeof useNativeChatTranscriptSlots> {
  const built = useNativeChatTranscriptSlots(input)
  const inSubagentSheet = useContext(NativeChatInSubagentSheet)
  const view = useNativeChatBotConversationView()
  const mine = built.botChat && view === 'mine' && !inSubagentSheet
  const { slots, liveLine } = built
  const liveTurnKey = input.liveTurnKey
  const filtered = useMemo(
    () => (mine ? nativeChatMyConversationSlots(slots).slots : slots),
    [mine, slots]
  )
  const hideLive = mine && liveLine !== null && nativeChatHidesLiveTurn(slots, liveTurnKey)
  return { ...built, slots: filtered, liveLine: hideLive ? null : liveLine }
}
