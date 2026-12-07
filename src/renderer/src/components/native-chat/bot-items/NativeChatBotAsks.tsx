import type { Bot } from '../../../../../shared/bot-types'
import { NativeChatPairedServerAskStack } from '../paired-server-asks/NativeChatPairedServerAskStack'
import { NativeChatPinnedBotQuestions } from './NativeChatPinnedBotQuestions'

/** What a bot's chat keeps above its message box: paired servers' asks and its own pinned questions. */
export function NativeChatBotAsks({
  bot,
  sessionId,
  down
}: {
  bot: Bot | null
  sessionId: string
  /** The chat's host is unreachable or stopped, so no question is offered. */
  down: boolean
}): React.JSX.Element {
  return (
    <>
      <NativeChatPairedServerAskStack bot={bot} sessionId={sessionId} />
      <NativeChatPinnedBotQuestions bot={down ? null : bot} sessionId={sessionId} />
    </>
  )
}
