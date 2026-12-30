import type { ConnectorAsker } from '#shared/connectors/connector-cloud-contract'
import type { ReadyAsker } from '../../external-conversations/external-conversation-chain'
import { refused } from '../../external-conversations/external-conversation-types'
import { withGroupIdsNow } from '../../local-connectors/moved-groups'
import {
  canActOnLocalConversation,
  localGroupAllowed,
  localSenderRole,
  type SenderRole
} from '../../local-connectors/sender-role'
import type { ChatIncoming } from '#shared/plugins/workers/plugin-chat-protocol'
import type { ChatAppInboxAccount, ChatAppInboxDeps } from './chat-app-inbox'
import type { Asked } from './chat-app-start-input'

/** As at admission, but by the list of now. */
function roleNow(
  { state, bot: botOf }: Pick<ChatAppInboxDeps, 'state' | 'bot'>,
  { account, message, isGroup }: Asked
): SenderRole | null {
  const { chat, sender, addressed } = message
  const saved = botOf(account.botId)
  const bot = saved && withGroupIdsNow(saved, 'plugin', state.movedGroups)
  if (!bot) {
    return null
  }
  const owner = sender.bot ? null : account.owner
  const isForAll =
    isGroup &&
    !sender.bot &&
    addressed === 'me' &&
    localGroupAllowed(bot, 'plugin', account.id, state.chatNow(account.id, chat.id))
  return (
    localSenderRole(bot, 'plugin', account.id, owner, sender.id) ?? (isForAll ? 'member' : null)
  )
}

/** A message can wait for its turn; whoever was taken off the list meanwhile starts nothing. */
export const askerNow =
  (
    deps: Pick<ChatAppInboxDeps, 'state' | 'bot'>,
    asked: Asked,
    asker: ConnectorAsker | undefined
  ): ReadyAsker =>
  async () => {
    const role = roleNow(deps, asked)
    return role && asker ? { ...asker, role } : refused('conversation_cancelled')
  }

/** Whether somebody may answer a question, at each moment that it is asked. */
export const mayAnswerNow =
  (
    { bot }: Pick<ChatAppInboxDeps, 'bot'>,
    { id, botId, owner }: ChatAppInboxAccount,
    sender: ChatIncoming['sender']
  ) =>
  (): boolean =>
    canActOnLocalConversation(bot(botId) ?? { members: [] }, 'plugin', id, owner, sender.id)
