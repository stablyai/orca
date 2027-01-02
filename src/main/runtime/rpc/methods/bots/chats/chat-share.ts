// `bots.chats.share`: a person shares one of their chats with others who have the bot, who then read all
// of it and write in it; naming nobody stops it. Only its own person shares a chat, and the bot's owner
// can take it back too.
import { SHARE_BY_BOT } from '#shared/bots/sharing/bot-share-rpc-methods'
import { isBotChatSharingReleased } from '#shared/bots/sharing/bot-chat-sharing-release'
import { BotChatsShare } from '#shared/rpc-contract/bots-params'
import { isShareableBotChat } from '../../../../../bots/chat-tree/bot-chat-tree-host'
import {
  chatShareablePeople,
  narrowsChatShare,
  setBotChatShare
} from '../../../../../bots/team-share/bot-chat-share-changes'
import { actingTeammateOf } from '../../../../../bots/team-share/bot-share-chats'
import { readBotConversationActsFor } from '../../../../../bots/access/bot-conversation-acts-for'
import { chatWorkPerson } from '../../../../../bots/team-share/chat-work-person'
import { isOwnerWork, isWorkOf } from '../../../../../bots/team-share/work-person'
import { createChatOrcaSessionIdResolver } from '../../../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import { MEMBER_SCOPED } from '../../../callers/rpc-method-callers'
import { defineMethod, InvalidArgumentError } from '../../../core'
import { botById } from '../access/caller-bot'
import { ownerOnly, requireTeamSharing } from '../access/caller-gates'

const NOT_THIS_CHAT = 'This chat can’t be shared.'

export const BOT_CHATS_SHARE_METHOD = defineMethod({
  name: 'bots.chats.share',
  permission: 'workspace',
  share: SHARE_BY_BOT,
  callers: { phone: 'execution-host', teammate: MEMBER_SCOPED },
  params: BotChatsShare,
  handler: async ({ botId, chatId: named, everyone, accountIds }, context) => {
    ownerOnly(context, 'Only people share their chats, in Orca.')
    requireTeamSharing()
    if (!isBotChatSharingReleased()) {
      throw new InvalidArgumentError('Sharing a chat isn’t available yet.')
    }
    const { runtime } = context
    const bot = botById(context, botId)
    if (!(await isShareableBotChat(runtime, bot, named))) {
      throw new InvalidArgumentError(NOT_THIS_CHAT)
    }
    const chatId = createChatOrcaSessionIdResolver()(named)
    const share = { everyone, accountIds: [...new Set(accountIds)] }
    // Its stamp itself: `workPersonOfSession` calls every chat the owner's once no teammate is left.
    const person = chatWorkPerson(readBotConversationActsFor(runtime, chatId))
    const teammate = actingTeammateOf(context)
    const isTheirs = teammate ? isWorkOf(person, teammate) : isOwnerWork(person)
    if (!isTheirs && (teammate || !narrowsChatShare(runtime, chatId, share))) {
      throw new InvalidArgumentError('Only the person who started this chat can share it.')
    }
    const people = chatShareablePeople(runtime, bot, chatId)
    if (!share.accountIds.every((id) => people.includes(id))) {
      throw new InvalidArgumentError('A chat can be shared only with people who have this bot.')
    }
    await setBotChatShare(runtime, bot, chatId, share)
    return { ok: true as const }
  }
})
