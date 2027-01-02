import { hostSalvageStore } from '../../../bots/soul-memory/bot-memory-salvage-store'
import { revokeDeletedBotShareDevices } from '../../../bots/team-share/bot-share-access'
import type { BotController } from '../../../bots/core/bot-controller'
import type { UnsettledBotSessions } from '../../../bots/chats/bot-unsettled-sessions'
import type { BotLookAroundStore } from '../../../bots/look-around/bot-look-around-store'
import type { InstalledChatAppHost } from '../../../plugins/chat-apps/chat-app-host-install'
import type { InstalledLarkHost, LarkHostService } from '../../../lark/lark-host-install'
import type {
  InstalledTelegramHost,
  TelegramHostService
} from '../../../telegram/telegram-host-install'
import { dropOffers } from '../../../bots/connectors/bot-offered-files'
import { loadBotSubsystems } from '../../construction/bot-subsystems-slot'
import type { LazyBotShareServices } from '../../orca-runtime-bot-shares'
import type { RuntimeBotsDeps } from '../runtime-bots-contract'
import type { BotWishes } from '../../../bots/wishes/bot-wishes'
import type { BotWorkStores } from './bot-work-stores'

/** The chat apps a bot may be connected to; each is null until this host runs it. */
export type BotMessagingHosts = {
  telegramHost: TelegramHostService | null
  telegramHostLifecycle: Omit<InstalledTelegramHost, 'stop'> | null
  larkHost: LarkHostService | null
  larkHostLifecycle: Omit<InstalledLarkHost, 'stop'> | null
  chatAppHostLifecycle: InstalledChatAppHost | null
}

/** Everything the runtime keeps for a bot outside its record. */
type BotLeftovers = {
  bots: BotController
  shares: LazyBotShareServices
  lookAround: BotLookAroundStore
  unsettledSessions: UnsettledBotSessions
  work: BotWorkStores
  wishes: Pick<BotWishes, 'forget'>
  messaging: BotMessagingHosts
}

export async function leaveBotGroups(
  { host }: { host: Pick<RuntimeBotsDeps['host'], 'service'> },
  botId: string,
  isGone?: () => boolean
): Promise<void> {
  const { forgetPairedServerAsksOf } =
    await import('../../orchestration/federation/paired-server-asks/paired-server-ask-removal')
  forgetPairedServerAsksOf(host.service, botId)
  return (await loadBotSubsystems()).runtimeBotGroups(host.service).removeBot(botId, isGone)
}

/** Clears what a deleted bot leaves behind. The delete waits for its items and its teammates' access only. */
export async function forgetDeletedBot(
  { host, workspaceRemoval }: RuntimeBotsDeps,
  { bots, shares, lookAround, unsettledSessions, work, wishes, messaging }: BotLeftovers,
  botId: string
): Promise<void> {
  const pendingPicks = shares.picks()
  void pendingPicks.then((picks) => picks.forget(botId)).catch(() => undefined)
  lookAround.forget(botId)
  void dropOffers((offer) => offer.botId === botId).catch(() => undefined)
  unsettledSessions.forget(botId)
  void work.botWork.forgetBot(botId)
  void wishes.forget(botId).catch(() => undefined)
  await work.botItems.forgetBot(botId)
  bots.memory.removed(botId)
  bots.soul.removed(botId)
  const salvage = hostSalvageStore()
  void salvage.forget(botId).catch(() => undefined)
  // A deleted agent leaves no teammate workspace or device that reached it.
  await workspaceRemoval().teammateWorkspaceEnding.endUnshared()
  await revokeDeletedBotShareDevices(host.botShareDevices, botId)
  void forgetOnTelegram(messaging, botId)?.catch(() => undefined)
  void forgetOnLark(messaging, botId)?.catch(() => undefined)
  void bots.slackIcons.forget(botId).catch(() => undefined)
}

/** Of a bot that gets a new owner: who set them up is the owner there. */
export async function forgetLocalChatApps(hosts: BotMessagingHosts, botId: string): Promise<void> {
  await Promise.all([forgetOnTelegram(hosts, botId), forgetOnLark(hosts, botId)])
}

/** Also while the app is off: nothing starts it again for a bot that is gone. */
function forgetOnLark({ larkHost, larkHostLifecycle }: BotMessagingHosts, botId: string) {
  return larkHost
    ? larkHost.forgetBot(botId)
    : larkHostLifecycle &&
        import('../../../lark/lark-credential-store').then(({ LarkCredentialStore }) =>
          new LarkCredentialStore(larkHostLifecycle.credentialFilePath()).deleteAppsForBot(botId)
        )
}

function forgetOnTelegram(
  { telegramHost, telegramHostLifecycle }: BotMessagingHosts,
  botId: string
) {
  return telegramHost
    ? telegramHost.forgetBot(botId)
    : telegramHostLifecycle?.startIfConfigured().then(async (started) => {
        if (started) {
          return started.forgetBot(botId)
        }
        const { TelegramCredentialStore } =
          await import('../../../telegram/telegram-credential-store')
        const path = telegramHostLifecycle.credentialFilePath()
        await new TelegramCredentialStore(path).deleteBotsForBot(botId)
      })
}
