// Gent's one seam into Orca's transcript: in a bot's chat the working line replaces the live turn's command rows.
import type { NativeChatLiveLine } from '../../../../shared/native-chat/transcript/row-content/native-chat-live-line'
import { useNativeChatShownRows } from '../native-chat/conversation/slots/use-native-chat-shown-rows'
import { NativeChatTurnActivityLine } from '../native-chat/messages/reasoning/NativeChatTurnActivityLine'
import type { BotChatIdentity } from '../bots/use-bot-chat-identity'
import type { NativeChatTranscriptRowContext } from '../native-chat/messages/rows/NativeChatTranscriptRow'
import type { GentLiveWork } from './gent-working-phrase'
import { useGentLiveWork } from './use-gent-live-work'
import { GentLiveLine } from './GentLiveLine'

export function useGentShownRows(
  turnRows: Parameters<typeof useNativeChatShownRows>[0],
  working: boolean,
  bot: BotChatIdentity | null | undefined
): ReturnType<typeof useGentLiveWork> {
  return useGentLiveWork(useNativeChatShownRows(turnRows), turnRows.liveTurnKey, working, bot)
}

/** The live turn's line: Gent's working line in a bot's chat, Orca's own in any other. */
export function GentTranscriptLiveLine({
  line,
  context,
  work
}: {
  line: NativeChatLiveLine
  context: NativeChatTranscriptRowContext
  work: GentLiveWork | null
}): React.JSX.Element {
  return work ? (
    <GentLiveLine line={line} bot={context.turnBot} work={work} />
  ) : (
    <NativeChatTurnActivityLine line={line} context={context} />
  )
}
