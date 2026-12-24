// A group member's request lands in the target's chat in the sender's group, never another chat.
import type { GroupPeerScope } from '../../../../../bots/bot-group-peer-requests'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { toOtherChat } from './bot-chat-self-mail'
import type { ReceivingBot } from './bot-recipient'

/** The chat a request lands in: the chat it names (null: none), or for a group member the target's
 *  chat in its group. Refuses `--chat new` there, and a chat the sender named (by `--chat` or address)
 *  other than that one. A chat picked for the sender (`--item`'s, a maker comment's) still goes to
 *  the group. */
export function groupRequestChat(
  groupScope: Pick<GroupPeerScope, 'target'> | null,
  { receiving, chatPicked }: { receiving: ReceivingBot; chatPicked?: boolean },
  targetName: string
): string | null {
  if (!groupScope) {
    return receiving.chat
  }
  if (receiving.newChat) {
    throw new OrchestrationError(
      'invalid_argument',
      "A group's bots answer in the group's own chats, so send it again without --chat new."
    )
  }
  if (receiving.explicitHome) {
    throw new OrchestrationError(
      'invalid_argument',
      "A group's bots answer in the group's own chats, so send it again without --chat home."
    )
  }
  // The named chat is one of the target's, so any chat but its group member session is outside.
  if (receiving.chat && !chatPicked && toOtherChat(receiving, groupScope.target.sessionId)) {
    throw new OrchestrationError(
      'invalid_argument',
      `That chat is ${targetName}'s outside this room, and from here only ${targetName}'s chat in this room can be reached. Nothing was sent.`
    )
  }
  return groupScope.target.sessionId
}
