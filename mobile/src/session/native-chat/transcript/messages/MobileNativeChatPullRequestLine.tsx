import type { NativeChatTextBlock } from '../../../../../../src/shared/native-chat/native-chat-types'
import { PULL_REQUEST_REVIEW_PRESENTATION } from '../../../../../../src/shared/native-chat/transcript/notices/native-chat-pull-request-review'
import { MobileNativeChatPullRequestEventLine } from './MobileNativeChatPullRequestEventLine'
import { MobileNativeChatPullRequestReviewLine } from './MobileNativeChatPullRequestReviewLine'

/** A host line about the chat's pull request: a CI result, or a review. */
export function MobileNativeChatPullRequestLine(props: {
  block: NativeChatTextBlock
  messageId: string
  timestamp: number | null
  fontScale: number
  onLongPress?: () => void
}): React.JSX.Element {
  return props.block.presentation === PULL_REQUEST_REVIEW_PRESENTATION ? (
    <MobileNativeChatPullRequestReviewLine {...props} />
  ) : (
    <MobileNativeChatPullRequestEventLine {...props} />
  )
}
