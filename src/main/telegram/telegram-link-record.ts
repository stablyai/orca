// A bot record's Telegram links and the people each lets ask: the cap, and Reconnect's swap.
import {
  BOT_MAX_CONNECTOR_WORKSPACES,
  botMemberSource,
  botTelegramBots,
  type Bot,
  type BotMember,
  type BotTelegramLink
} from '../../shared/bot-types'
import {
  BOT_TELEGRAM_LINK_LIMIT,
  type ConnectorTelegramBotStatus
} from '../../shared/connector-bot-telegram-contract'
import type { TelegramBotCredential } from './telegram-credential-store'
import type { TelegramHostService } from './telegram-host-service'
import type { TelegramPollerDiagnosticsSnapshot } from './telegram-poller'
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

/** The saved record's edit for a group whose id changed: its Who can ask entry goes on under `to`. */
export function telegramMovedGroupEdit(
  saved: Pick<Bot, 'members'>,
  telegramBotId: string,
  from: string,
  to: string
): Partial<Bot> {
  const isGroup = (m: BotMember, id: string) =>
    botMemberSource(m) === 'telegram' &&
    m.kind === 'group' &&
    m.workspaceId === telegramBotId &&
    m.id === id
  if (!saved.members.some((m) => isGroup(m, from))) {
    return {}
  }
  return {
    members: saved.members
      .filter((m) => !isGroup(m, to))
      .map((m) => (isGroup(m, from) ? { ...m, id: to } : m))
  }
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
async function saveTelegramLink(
  updateBot: UpdateBotFn,
  cred: TelegramBotCredential,
  replace: string | undefined
): Promise<{ saved: boolean; hadLink: boolean }> {
  const link: BotTelegramLink = {
    telegramBotId: cred.telegramBotId,
    botUsername: cred.botUsername,
    ...(cred.botName ? { botName: cred.botName } : {}),
    ownerTelegramUserId: cred.ownerUserId,
    ...(cred.ownerName ? { ownerName: cred.ownerName } : {}),
    ...(cred.ownerUsername ? { ownerUsername: cred.ownerUsername } : {})
  }
  let saved = true
  let hadLink = false
  await updateBot(cred.botId, (bot) => {
    hadLink = botTelegramBots(bot).some((b) => b.telegramBotId === cred.telegramBotId)
    const edit = telegramLinkEdit(bot, link, replace)
    saved = edit !== null
    return edit ?? {}
  })
  return { saved, hadLink }
}

/** The saved record's edit once someone claims a link connected by token. */
export function telegramOwnerEdit(
  saved: Bot,
  telegramBotId: string,
  owner: Pick<BotTelegramLink, 'ownerName' | 'ownerUsername'> & { ownerUserId: string }
): Partial<Bot> {
  const links = botTelegramBots(saved)
  if (!links.some((b) => b.telegramBotId === telegramBotId)) {
    return {}
  }
  return {
    telegramBots: links.map((b) =>
      b.telegramBotId === telegramBotId
        ? {
            ...b,
            ownerTelegramUserId: owner.ownerUserId,
            ownerName: owner.ownerName,
            ownerUsername: owner.ownerUsername
          }
        : b
    )
  }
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

const commitTurns = new Map<string, Promise<unknown>>()

/** One at a time for a Telegram bot, so none takes another's unsaved credential for the earlier one. */
export function commitTelegramLink(
  ...args: Parameters<typeof commitInTurn>
): ReturnType<typeof commitInTurn> {
  const { telegramBotId } = args[2]
  const run = () => commitInTurn(...args)
  const turn = (commitTurns.get(telegramBotId) ?? Promise.resolve()).then(run, run)
  commitTurns.set(telegramBotId, turn)
  return turn
}

/** The credential first, then the record. A record write that fails or has no room puts back
 *  the credential there was, or none, so neither is ever left without the other; then a replaced link's
 *  own credential goes. Null when the record had no room. */
async function commitInTurn(
  host: Pick<TelegramHostService, 'attachBot' | 'detachBot' | 'getCredential'>,
  updateBot: UpdateBotFn,
  cred: TelegramBotCredential,
  replace: string | undefined
): Promise<{ status: ConnectorTelegramBotStatus; hadLink: boolean } | null> {
  const previous = host.getCredential(cred.telegramBotId)
  const status = await host.attachBot(cred)
  let saved = false
  let hadLink = false
  try {
    ;({ saved, hadLink } = await saveTelegramLink(updateBot, cred, replace))
  } finally {
    if (!saved) {
      const undone = previous ? host.attachBot(previous) : host.detachBot(cred.telegramBotId)
      await undone.catch(() => undefined)
    }
  }
  if (!saved) {
    return null
  }
  if (replace) {
    await host.detachBot(replace)
  }
  return { status, hadLink }
}

export function toTelegramBotStatus(
  c: TelegramBotCredential,
  d: TelegramPollerDiagnosticsSnapshot | null
): ConnectorTelegramBotStatus {
  return {
    telegramBotId: c.telegramBotId,
    botId: c.botId,
    botUsername: c.botUsername,
    botName: c.botName,
    ownerTelegramUserId: c.ownerUserId,
    ownerName: c.ownerName,
    ownerUsername: c.ownerUsername,
    canReadAllGroupMessages: c.canReadAllGroupMessages,
    canJoinGroups: c.canJoinGroups,
    hasTopicsEnabled: c.hasTopicsEnabled,
    pollState: d?.pollState ?? 'disconnected'
  }
}
