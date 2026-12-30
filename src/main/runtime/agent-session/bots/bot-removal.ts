import { hostSalvageStore } from '../../../bots/soul-memory/bot-memory-salvage-store'
import { revokeDeletedBotShareDevices } from '../../../bots/team-share/bot-share-access'
import type { BotController } from '../../../bots/core/bot-controller'
import type { UnsettledBotSessions } from '../../../bots/chats/bot-unsettled-sessions'
import type { BotLookAroundStore } from '../../../bots/look-around/bot-look-around-store'
import type { InstalledChatAppHost } from '../../../plugins/chat-apps/chat-app-host-install'
import type { InstalledLarkHost, LarkHostService } from '../../../lark/lark-host-install'
import type { InstalledWeComHost, WeComHostService } from '../../../wecom/wecom-host-install'
import type {
  InstalledTelegramHost,
  TelegramHostService
} from '../../../telegram/telegram-host-install'
import { loadBotSubsystems } from '../../construction/bot-subsystems-slot'
import type { LazyBotShareServices } from '../../orca-runtime-bot-shares'
import type { RuntimeBotsDeps } from '../runtime-bots-contract'
import type { BotWorkStores } from './bot-work-stores'

/** The chat apps a bot may be connected to; each is null until this host runs it. */
export type BotMessagingHosts = {
  telegramHost: TelegramHostService | null
  telegramHostLifecycle: Omit<InstalledTelegramHost, 'stop'> | null
  larkHost: LarkHostService | null
  larkHostLifecycle: Omit<InstalledLarkHost, 'stop'> | null
  wecomHost: WeComHostService | null
  wecomHostLifecycle: Omit<InstalledWeComHost, 'stop'> | null
  chatAppHostLifecycle: InstalledChatAppHost | null
}

/** Everything the runtime keeps for a bot outside its record. */
type BotLeftovers = {
  bots: BotController
  shares: LazyBotShareServices
  lookAround: BotLookAroundStore
  unsettledSessions: UnsettledBotSessions
  work: BotWorkStores
  messaging: BotMessagingHosts
}

export async function leaveBotGroups({ host }: RuntimeBotsDeps, botId: string): Promise<void> {
  const { forgetPairedServerAsksOf } =
    await import('../../orchestration/federation/paired-server-asks/paired-server-ask-removal')
  forgetPairedServerAsksOf(host.service, botId)
  return (await loadBotSubsystems()).runtimeBotGroups(host.service).removeBot(botId)
}

/** Clears what a deleted bot leaves behind. The delete waits for its items and its teammates' access only. */
export async function forgetDeletedBot(
  { host, workspaceRemoval }: RuntimeBotsDeps,
  { bots, shares, lookAround, unsettledSessions, work, messaging }: BotLeftovers,
  botId: string
): Promise<void> {
  const pendingPicks = shares.picks()
  void pendingPicks.then((picks) => picks.forget(botId)).catch(() => undefined)
  lookAround.forget(botId)
  unsettledSessions.forget(botId)
  void work.botWork.forgetBot(botId)
  await work.botItems.forgetBot(botId)
  bots.memory.removed(botId)
  const salvage = hostSalvageStore()
  void salvage.forget(botId).catch(() => undefined)
  // A deleted agent leaves no teammate workspace or device that reached it.
  await workspaceRemoval().teammateWorkspaceEnding.endUnshared()
  await revokeDeletedBotShareDevices(host.botShareDevices, botId)
  void forgetOnTelegram(messaging, botId)?.catch(() => undefined)
  void messaging.larkHost?.forgetBot(botId).catch(() => undefined)
  void forgetOnWecom(messaging, botId)?.catch(() => undefined)
  void bots.slackIcons.forget(botId).catch(() => undefined)
}

function forgetOnTelegram(
  { telegramHost, telegramHostLifecycle }: BotMessagingHosts,
  botId: string
) {
  return telegramHost
    ? telegramHost.forgetBot(botId)
    : telegramHostLifecycle?.startIfConfigured().then((started) => started?.forgetBot(botId))
}

/** The connector may be switched off, so its saved files are cleaned without starting a host. */
function forgetOnWecom({ wecomHost, wecomHostLifecycle }: BotMessagingHosts, botId: string) {
  if (wecomHost) {
    return wecomHost.forgetBot(botId)
  }
  const credentialFilePath = wecomHostLifecycle?.credentialFilePath()
  return credentialFilePath
    ? import('../../../wecom/wecom-forget').then(({ forgetSavedWecomBot }) =>
        forgetSavedWecomBot(credentialFilePath, botId)
      )
    : undefined
}
