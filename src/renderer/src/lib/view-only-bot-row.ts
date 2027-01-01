// The one read a view-only person's Orca makes of a bot, and the sidebar row it makes of it: their host
// refuses its bot list, so nothing else can say what to show.
import { sharedBotHostOf } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { BotSharePageSchema, type BotSharePage } from '#shared/bots/sharing/bot-share-page'
import { publishBots, readHostBots } from './bot-catalog-snapshot'
import { callBotRpc, type BotRef } from './bot-hosts'
import { isViewOnlyBotRow, viewOnlyBotRow } from './shared-bot-placeholder'

const PAGE_TIMEOUT_MS = 30_000

export async function readBotSharePage(
  bot: BotRef,
  options: { background?: boolean; signal?: AbortSignal } = {}
): Promise<BotSharePage> {
  const { page } = await callBotRpc(
    bot,
    'bots.sharePage.read',
    { botId: bot.id },
    { timeoutMs: PAGE_TIMEOUT_MS, ...options }
  )
  return BotSharePageSchema.parse(page)
}

/** Lists the host's one bot as view only. With no page read, a row already listed stays as it was. */
export function publishViewOnlyRow(hostId: BotRef['hostId'], page: BotSharePage | null): void {
  const view = sharedBotHostOf(hostId)
  if (!view) {
    return
  }
  const listed = page ? undefined : readHostBots(hostId).find(isViewOnlyBotRow)
  publishBots(
    [listed ?? viewOnlyBotRow(view, page)],
    { threadReplies: false, webhooks: undefined },
    hostId
  )
}
