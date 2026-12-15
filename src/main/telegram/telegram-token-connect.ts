// Connect a Telegram bot with a pasted @BotFather token; it answers no one until its pair code claims it.
import { botTelegramBots, type Bot } from '../../shared/bot-types'
import {
  BOT_TELEGRAM_CONNECT_FAILED,
  BOT_TELEGRAM_LINK_LIMIT,
  BOT_TELEGRAM_NOT_CONNECTED,
  BOT_TELEGRAM_TOKEN_IN_USE,
  BOT_TELEGRAM_TOKEN_REJECTED,
  extractTelegramBotIdFromToken,
  type ConnectorTelegramClaimResult
} from '../../shared/connector-bot-telegram-contract'
import type { LocalConnectorConnectHost } from '../connector-cloud/local-connector-host-rpc'
import type { TelegramBotCredential } from './telegram-credential-store'
import type { TelegramHostService } from './telegram-host-service'
import { telegramPairingRefusal } from './telegram-link-record'
import { finishTelegramConnect, type UpdateBotFn } from './telegram-setup-service'

type TelegramConnectHost = LocalConnectorConnectHost<TelegramHostService, TelegramBotCredential>

type ClaimRpcResult =
  | { ok: true; value: ConnectorTelegramClaimResult }
  | { ok: false; error: string }

/** The same local connect as one-tap's handoff, with no owner yet; the token never leaves this host. */
export async function connectTelegramWithToken(p: {
  host: TelegramConnectHost
  allBots?: readonly Pick<Bot, 'id' | 'telegramBots'>[]
  updateBot: UpdateBotFn
  bot: Pick<Bot, 'id' | 'telegramBots'>
  token: string
  replaceTelegramBotId?: string
  apiBaseUrl?: string
  fetchFn?: typeof fetch
}): Promise<ClaimRpcResult> {
  const refused = telegramPairingRefusal(p.bot, p.replaceTelegramBotId)
  if (refused) {
    return { ok: false, error: refused }
  }
  const { host } = p
  const recovering = typeof host === 'function'
  let activeHost: TelegramHostService | null = recovering ? null : host
  const id = extractTelegramBotIdFromToken(p.token)
  const known = id ? (activeHost?.getCredential(id) ?? null) : null
  const usedElsewhere =
    (known && known.botId !== p.bot.id) ||
    Boolean(
      recovering &&
      id &&
      p.allBots?.some(
        (entry) =>
          entry.id !== p.bot.id && botTelegramBots(entry).some((b) => b.telegramBotId === id)
      )
    )
  if (usedElsewhere) {
    return { ok: false, error: BOT_TELEGRAM_TOKEN_IN_USE }
  }
  const savedLink =
    recovering && id
      ? botTelegramBots(p.bot).find((entry) => entry.telegramBotId === id)
      : undefined
  const connectHost: TelegramConnectHost = recovering
    ? async (cred) => {
        activeHost = await host(cred)
        return activeHost
      }
    : host
  const res = await finishTelegramConnect({
    ...p,
    host: connectHost,
    input: {
      botId: p.bot.id,
      token: p.token,
      // The same bot pasted again keeps whoever already claimed it.
      ownerUserId: known?.ownerUserId ?? savedLink?.ownerTelegramUserId,
      ownerName: known?.ownerName ?? savedLink?.ownerName,
      ownerUsername: known?.ownerUsername ?? savedLink?.ownerUsername,
      ...(p.replaceTelegramBotId ? { replaceTelegramBotId: p.replaceTelegramBotId } : {})
    }
  })
  if (res.status === 'webhook_conflict') {
    return { ok: false, error: BOT_TELEGRAM_TOKEN_IN_USE }
  }
  if (res.status === 'auth_error') {
    const rejected = res.error === 'unauthorized' || res.error === 'invalid_token'
    return {
      ok: false,
      // Other errors may quote Telegram's reply, so only known codes reach the dialog.
      error: rejected
        ? BOT_TELEGRAM_TOKEN_REJECTED
        : res.error === BOT_TELEGRAM_LINK_LIMIT
          ? res.error
          : BOT_TELEGRAM_CONNECT_FAILED
    }
  }
  return activeHost
    ? telegramClaimState(activeHost, res.bot.telegramBotId)
    : { ok: false, error: BOT_TELEGRAM_CONNECT_FAILED }
}

/** Whether a bot connected by token has its owner yet, with the code to send while it does not. */
export function telegramClaimState(
  host: TelegramHostService,
  telegramBotId: string
): ClaimRpcResult {
  const cred = host.getCredential(telegramBotId)
  if (!cred) {
    return { ok: false, error: BOT_TELEGRAM_NOT_CONNECTED }
  }
  const bot = host.toStatus(cred)
  return {
    ok: true,
    value: cred.ownerUserId
      ? { status: 'claimed', bot }
      : { status: 'pending', bot, code: host.claimCodes.current(telegramBotId) }
  }
}
