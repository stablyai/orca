import { parsePullRequestBotPost } from '../../../../../../src/shared/native-chat/transcript/notices/native-chat-pull-request-bot-post'
import * as Chat from '../../../../../../src/shared/native-chat/native-chat-types'
import { CODEX_BROWSER_COMPLETION_PRESENTATION } from '../../../../../../src/shared/agent-session/journal/codex-browser-completion'
import { PULL_REQUEST_BOT_POST_PRESENTATION } from '../../../../../../src/shared/native-chat/transcript/notices/native-chat-pull-request-bot-post-presentation'
import { PULL_REQUEST_EVENT_PRESENTATION } from '../../../../../../src/shared/native-chat/transcript/notices/native-chat-pull-request-event'
import {
  PI_GOAL_EVENT_PRESENTATION,
  readPiGoalEventFrame
} from '../../../../../../src/shared/native-chat/transcript/notices/pi-goal-event'
import { MobileNativeChatNoticeRow } from '../notices/MobileNativeChatNoticeRow'
import { MobileNativeChatPiGoalEventRow } from '../notices/MobileNativeChatPiGoalEventRow'
import { MobileNativeChatPullRequestBotPostLine } from './MobileNativeChatPullRequestBotPostLine'
import { MobileNativeChatPullRequestEventLine } from './MobileNativeChatPullRequestEventLine'
import { MobileNativeChatBrowserCompletionRow } from './MobileNativeChatBrowserCompletionRow'

/** What a system row leads with: a pull request line, a finished browser task, or its notice. */
export function MobileNativeChatSystemLead({
  message,
  blocks,
  fontScale,
  onLongPress
}: {
  message: Chat.NativeChatMessage
  blocks: Chat.NativeChatBlock[]
  fontScale: number
  onLongPress: (() => void) | undefined
}): React.JSX.Element {
  const [first] = blocks
  // A roster is not tool activity, so it stays out of the settled-tools collapse.
  const pullRequestEvent = blocks.find(
    (block): block is Chat.NativeChatTextBlock =>
      Chat.isTextBlock(block) && block.presentation === PULL_REQUEST_EVENT_PRESENTATION
  )
  if (pullRequestEvent) {
    return (
      <MobileNativeChatPullRequestEventLine
        block={pullRequestEvent}
        messageId={message.id}
        timestamp={message.timestamp}
        fontScale={fontScale}
        onLongPress={onLongPress}
      />
    )
  }
  if (first?.type === 'text' && first.presentation === PULL_REQUEST_BOT_POST_PRESENTATION) {
    const post = parsePullRequestBotPost(first.text, message.id)
    if (post) {
      return (
        <MobileNativeChatPullRequestBotPostLine
          post={post}
          timestamp={message.timestamp}
          fontScale={fontScale}
          onLongPress={onLongPress}
        />
      )
    }
  }
  if (first?.type === 'text' && first.presentation === CODEX_BROWSER_COMPLETION_PRESENTATION) {
    return (
      <MobileNativeChatBrowserCompletionRow
        title={first.text}
        timestamp={message.timestamp}
        fontScale={fontScale}
      />
    )
  }
  const piGoalEvent = blocks.find(
    (block): block is Chat.NativeChatTextBlock =>
      Chat.isTextBlock(block) && block.presentation === PI_GOAL_EVENT_PRESENTATION
  )
  if (piGoalEvent) {
    return (
      <MobileNativeChatPiGoalEventRow
        event={readPiGoalEventFrame(piGoalEvent.providerFrame)}
        fallbackText={piGoalEvent.text}
        timestamp={message.timestamp}
        fontScale={fontScale}
        onLongPress={onLongPress}
      />
    )
  }
  return (
    <MobileNativeChatNoticeRow
      blocks={blocks}
      fontScale={fontScale}
      onLongPress={onLongPress}
      cardId={message.id}
      timestamp={message.timestamp}
    />
  )
}
