import { join } from 'node:path'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { BotController } from '../core/bot-controller'
import { hostOwnerName } from '../team-share/bot-share-scoped-view'
import { localBotHomeFilesystem } from '../workspaces/bot-home'
import { BotWishStore } from './bot-wish-store'
import { BotWishes } from './bot-wishes'

export function runtimeBotWishes(
  runtime: OrcaRuntimeService,
  records: BotController,
  changed: (botId: string) => void
): BotWishes {
  return new BotWishes({
    store: new BotWishStore(() => join(getProfileUserDataPath(), 'bot-wishes.json')),
    bots: () => records.list(),
    fs: localBotHomeFilesystem,
    memory: records.memory,
    changed,
    ownerName: hostOwnerName,
    tell: async (wish, bot) => {
      const { tellBotWish } = await import('./bot-wish-mail')
      return tellBotWish(runtime, wish, bot)
    }
  })
}
