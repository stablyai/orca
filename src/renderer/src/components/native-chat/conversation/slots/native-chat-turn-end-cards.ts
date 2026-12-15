import type { NativeChatTurnDiff } from '../../../../../../shared/native-chat/tools/native-chat-turn-diffs'
import type { NativeChatOpenedPullRequest } from '../../../../../../shared/native-chat/tools/native-chat-opened-pull-requests'
import type { NativeChatTurnClaudeArtifact } from '../../../../../../shared/native-chat/tools/native-chat-claude-artifacts'

/** Cards a turn draws after its last row. */
export type NativeChatTurnEndCards = {
  turnDiff: NativeChatTurnDiff | undefined
  /** Pull requests this row's turn opened, drawn after it. */
  openedPullRequests?: readonly NativeChatOpenedPullRequest[]
  /** Claude artifacts this row's turn published, drawn after it. */
  claudeArtifacts?: readonly NativeChatTurnClaudeArtifact[]
}
