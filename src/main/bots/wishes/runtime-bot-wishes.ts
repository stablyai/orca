import { join } from 'node:path'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { BotController } from '../core/bot-controller'
import { hostOwnerName } from '../team-share/bot-share-scoped-view'
import { localBotHomeFilesystem } from '../workspaces/bot-home'
import { BotWishStore, type BotWishAudit, type StoredWish } from './bot-wish-store'
import { BotWishes } from './bot-wishes'

export function runtimeBotWishes(
  runtime: OrcaRuntimeService,
  records: BotController,
  changed: (botId: string) => void,
  decided: (wish: StoredWish, audit: BotWishAudit) => void
): BotWishes {
  return new BotWishes({
    store: new BotWishStore(() => join(getProfileUserDataPath(), 'bot-wishes.json')),
    bots: () => records.list(),
    fs: localBotHomeFilesystem,
    memory: records.memory,
    soul: records.soul,
    changed,
    audit: (botId) => records.shareRoles.auditOf(botId),
    decided,
    onTeam: (botId) => records.shareRoles.hasMembers(botId),
    ownerName: hostOwnerName,
    reaches: async (wish, bot) => {
      const { botChatMailReach } = await import('../../runtime/rpc/methods/bots/chats/chat-reach')
      return (await botChatMailReach(runtime, bot, wish.chatId)).kind === 'reachable'
    },
    tell: async (wish, bot) => {
      const { tellBotWish } = await import('./bot-wish-mail')
      return tellBotWish(runtime, wish, bot)
    }
  })
}
