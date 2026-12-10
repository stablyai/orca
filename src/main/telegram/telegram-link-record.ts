// A bot record's Telegram links and the people each lets ask: the cap, and Reconnect's swap.
import {
  BOT_MAX_CONNECTOR_WORKSPACES,
  botMemberSource,
  botTelegramBots,
  type Bot,
  type BotMember,
  type BotTelegramLink
} from '../../shared/bot-types'
import { BOT_TELEGRAM_LINK_LIMIT } from '../../shared/connector-bot-telegram-contract'
import type { TelegramBotCredential } from './telegram-credential-store'
import type { UpdateBotFn } from './telegram-setup-service'

/** The links the bot keeps once `telegramBotId` joins and `replace` leaves; null past the cap. */
export function telegramLinksAfter(
  bot: Pick<Bot, 'telegramBots'>,
  telegramBotId: string | null,
  replace: string | undefined
): BotTelegramLink[] | null {
  const kept = botTelegramBots(bot).filter(
    (b) => b.telegramBotId !== telegramBotId && b.telegramBotId !== replace
  )
  return kept.length < BOT_MAX_CONNECTOR_WORKSPACES ? kept : null
}

/** The replaced link's people, now on the new link; one entry per person. */
export function moveTelegramGrants(
  members: readonly BotMember[],
  from: string,
  to: string
): BotMember[] {
  const isTelegram = (m: BotMember, id: string) =>
    botMemberSource(m) === 'telegram' && m.workspaceId === id
  const already = new Set(members.filter((m) => isTelegram(m, to)).map((m) => m.id))
  return members.flatMap((m) =>
    !isTelegram(m, from) ? [m] : already.has(m.id) ? [] : [{ ...m, workspaceId: to }]
  )
}

/** Why a pairing may not start for this bot, or null. */
export function telegramPairingRefusal(
  bot: Pick<Bot, 'telegramBots'>,
  replace: string | undefined
): string | null {
  // Only this bot's own link can be replaced: the swap detaches it.
  if (replace && !botTelegramBots(bot).some((b) => b.telegramBotId === replace)) {
    return 'not_connected'
  }
  // Checked before Telegram creates a bot, so a full record never leaves one behind.
  return telegramLinksAfter(bot, null, replace) ? null : BOT_TELEGRAM_LINK_LIMIT
}

/** The saved record's edit for a paired link: in, a replaced link out with its people moved over.
 *  Null when the record has no room for it. */
export function telegramLinkEdit(
  saved: Bot,
  link: BotTelegramLink,
  replace: string | undefined
): Partial<Bot> | null {
  const kept = telegramLinksAfter(saved, link.telegramBotId, replace)
  if (!kept) {
    return null
  }
  return {
    telegramBots: [...kept, link],
    ...(replace ? { members: moveTelegramGrants(saved.members, replace, link.telegramBotId) } : {})
  }
}

/** One write of the saved record, so the old link keeps its people until the new one pairs and no
 *  edit made meanwhile is overwritten; false when the record has no room. */
export async function saveTelegramLink(
  updateBot: UpdateBotFn,
  cred: TelegramBotCredential,
  replace: string | undefined
): Promise<boolean> {
  const link: BotTelegramLink = {
    telegramBotId: cred.telegramBotId,
    botUsername: cred.botUsername,
    ...(cred.botName ? { botName: cred.botName } : {}),
    ownerTelegramUserId: cred.ownerUserId,
    ...(cred.ownerName ? { ownerName: cred.ownerName } : {}),
    ...(cred.ownerUsername ? { ownerUsername: cred.ownerUsername } : {})
  }
  let saved = true
  await updateBot(cred.botId, (bot) => {
    const edit = telegramLinkEdit(bot, link, replace)
    saved = edit !== null
    return edit ?? {}
  })
  return saved
}

/** The saved record's edit for a removed link: it and its people go. A grant with no link id applies
 *  to no Telegram bot (the router's rule), so those go too. */
export function telegramUnlinkEdit(saved: Bot, telegramBotId: string): Partial<Bot> {
  return {
    telegramBots: botTelegramBots(saved).filter((b) => b.telegramBotId !== telegramBotId),
    members: saved.members.filter(
      (m) =>
        !(botMemberSource(m) === 'telegram' && (!m.workspaceId || m.workspaceId === telegramBotId))
    )
  }
}
