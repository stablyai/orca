// Setup service for Telegram one-tap pairing, webhook guard, privacy check, candidate people & disconnect.
import type { Bot } from '../../shared/bot-types'
import {
  BOT_TELEGRAM_LINK_LIMIT,
  extractTelegramBotIdFromToken,
  isValidTelegramBotToken,
  normalizeTelegramUsername,
  type ConnectorTelegramCheckPrivacyResult,
  type ConnectorTelegramFinishConnectInput,
  type ConnectorTelegramFinishConnectResult,
  type ConnectorTelegramPairingPollResult,
  type ConnectorTelegramPairingStartResult
} from '../../shared/connector-bot-telegram-contract'
import type { LocalConnectorConnectHost } from '../connector-cloud/local-connector-host-rpc'
import { TelegramApiError } from './telegram-api-types'
import { TelegramBotApiClient } from './telegram-bot-api'
import type { TelegramBotCredential } from './telegram-credential-store'
import type { TelegramHostService } from './telegram-host-service'
import {
  commitTelegramLink,
  inTelegramLinkTurn,
  telegramPairingRefusal,
  telegramUnlinkEdit
} from './telegram-link-record'
import * as initialPhoto from './telegram-initial-photo'
import { applyInitialTelegramText } from './telegram-initial-text'
import type { TelegramPairingClient, TelegramPairingClientResult } from './telegram-pairing-client'

export { listTelegramCandidatePeople } from './telegram-people-directory'

type ActivePairing = {
  botId: string
  replaceTelegramBotId?: string
  expiresAt: number
  pendingHandoff?: ConnectorTelegramFinishConnectInput
  existedBeforeConnect?: boolean
  pendingWebhook?: ConnectorTelegramFinishConnectInput
  inFlightPoll?: Promise<ConnectorTelegramPairingPollResult>
}

export type UpdateBotFn = (botId: string, updater: (saved: Bot) => Partial<Bot>) => Promise<unknown>
const activePairings = new Map<string, ActivePairing>()

export const telegramPairingBotId = (pairingId: string): string | undefined =>
  activePairings.get(pairingId)?.botId

export function clearActiveTelegramPairings(): void {
  activePairings.clear()
  initialPhoto.forget()
}

export function cancelTelegramPairing(pairingId: string): void {
  activePairings.delete(pairingId)
  initialPhoto.forget(pairingId)
}

export async function startTelegramPairing(
  client: TelegramPairingClient,
  bot: Pick<Bot, 'id' | 'name' | 'telegramBots'>,
  replaceTelegramBotId?: string,
  now = Date.now(),
  opts?: { account?: string | null; profilePhotoJpeg?: string }
): Promise<TelegramPairingClientResult<ConnectorTelegramPairingStartResult>> {
  const refused = telegramPairingRefusal(bot, replaceTelegramBotId)
  if (refused) {
    return { ok: false, error: refused }
  }
  for (const [id, entry] of activePairings.entries()) {
    if (entry.expiresAt + 60_000 < now && !entry.pendingHandoff) {
      cancelTelegramPairing(id)
    }
  }
  const res = await client.startPairing(bot.name)
  if (!res.ok) {
    return res
  }
  activePairings.set(res.value.pairingId, {
    botId: bot.id,
    expiresAt: res.value.expiresAt,
    ...(replaceTelegramBotId ? { replaceTelegramBotId } : {})
  })
  initialPhoto.remember(res.value.pairingId, replaceTelegramBotId, opts)
  return { ok: true, value: res.value }
}

type TelegramConnectHost = LocalConnectorConnectHost<TelegramHostService, TelegramBotCredential>

type PollPairingParams = {
  pairingClient: TelegramPairingClient
  host: TelegramConnectHost
  updateBot: UpdateBotFn
  pairingId: string
  apiBaseUrl?: string
  fetchFn?: typeof fetch
  now?: number
  getCurrentAccount?: () => string | null | undefined
  initialPhotoTimeoutMs?: number
}

export function pollTelegramPairing(
  p: PollPairingParams
): Promise<ConnectorTelegramPairingPollResult> {
  const session = activePairings.get(p.pairingId)
  if (!session || ((p.now ?? Date.now()) >= session.expiresAt && !session.pendingHandoff)) {
    cancelTelegramPairing(p.pairingId)
    return Promise.resolve({ status: 'expired' })
  }
  if (session.inFlightPoll) {
    return session.inFlightPoll
  }
  const run = runPairingPoll(session, p).finally(() => {
    session.inFlightPoll = undefined
  })
  session.inFlightPoll = run
  return run
}

async function runPairingPoll(
  session: ActivePairing,
  p: PollPairingParams
): Promise<ConnectorTelegramPairingPollResult> {
  let input = session.pendingHandoff
  if (!input) {
    const polled = await p.pairingClient.pollPairing(p.pairingId)
    if (!polled.ok) {
      return { status: 'error', error: polled.error }
    }
    if (polled.value.status === 'pending') {
      session.expiresAt = polled.value.expiresAt ?? session.expiresAt
      return { status: 'pending', expiresAt: session.expiresAt }
    }
    if (polled.value.status === 'expired') {
      cancelTelegramPairing(p.pairingId)
      return { status: 'expired' }
    }
    input = {
      botId: session.botId,
      token: polled.value.token,
      botUsername: polled.value.botUsername,
      ownerUserId: polled.value.ownerUserId,
      ownerName: polled.value.ownerName,
      ownerUsername: polled.value.ownerUsername,
      ...(session.replaceTelegramBotId
        ? { replaceTelegramBotId: session.replaceTelegramBotId }
        : {})
    }
    // Cache burned token and initial-existence check once before local getMe/save so retries never orphan or misclassify a new bot.
    session.pendingHandoff = input
    session.existedBeforeConnect = await initialPhoto.wasConnected(p.host, input.token)
  }
  const finished = await finishTelegramConnect({ ...p, input })
  if (finished.status === 'connected') {
    activePairings.delete(p.pairingId)
    initialPhoto.launchIfNew(
      p,
      input.token,
      finished.bot.telegramBotId,
      session.existedBeforeConnect ?? false
    )
    if (!session.existedBeforeConnect && !session.replaceTelegramBotId) {
      const { apiBaseUrl, fetchFn } = p
      void applyInitialTelegramText(
        new TelegramBotApiClient({ token: input.token, apiBaseUrl, fetchFn })
      )
    }
    return finished
  }
  if (finished.status === 'webhook_conflict') {
    session.pendingWebhook = input
    return finished
  }
  if (finished.error === 'unauthorized' || finished.error === 'invalid_token') {
    cancelTelegramPairing(p.pairingId)
  }
  return { status: 'error', error: finished.error }
}

export async function finishTelegramConnect(p: {
  host: TelegramConnectHost
  updateBot: UpdateBotFn
  input: ConnectorTelegramFinishConnectInput
  apiBaseUrl?: string
  fetchFn?: typeof fetch
}): Promise<ConnectorTelegramFinishConnectResult> {
  const token = p.input.token.trim()
  if (!isValidTelegramBotToken(token) || !extractTelegramBotIdFromToken(token)) {
    return { status: 'auth_error', error: 'invalid_token' }
  }
  const api = new TelegramBotApiClient({ token, apiBaseUrl: p.apiBaseUrl, fetchFn: p.fetchFn })
  let me
  try {
    me = await api.getMe()
    const webhook = await api.getWebhookInfo()
    if (webhook.url) {
      if (!p.input.clearExistingWebhook) {
        return { status: 'webhook_conflict', webhookUrl: webhook.url }
      }
      await api.deleteWebhook(false)
    }
  } catch (error) {
    return {
      status: 'auth_error',
      error:
        error instanceof TelegramApiError && error.kind === 'unauthorized'
          ? 'unauthorized'
          : error instanceof Error
            ? error.message
            : 'connect_failed'
    }
  }
  const telegramBotId = String(me.id)
  const botUsername = normalizeTelegramUsername(me.username ?? p.input.botUsername ?? '')
  const ownerUsername = p.input.ownerUsername
    ? normalizeTelegramUsername(p.input.ownerUsername)
    : undefined
  const cred = {
    telegramBotId,
    botToken: token,
    botUsername,
    botName: me.first_name || undefined,
    botId: p.input.botId,
    ownerUserId: p.input.ownerUserId,
    ownerName: p.input.ownerName,
    ownerUsername,
    canReadAllGroupMessages: me.can_read_all_group_messages,
    canJoinGroups: me.can_join_groups,
    hasTopicsEnabled: me.has_topics_enabled,
    updatedAt: new Date().toISOString()
  }
  const existedBefore = typeof p.host !== 'function' && p.host.getCredential(telegramBotId) !== null
  const host = typeof p.host === 'function' ? await p.host(cred) : p.host
  const replace =
    p.input.replaceTelegramBotId !== telegramBotId ? p.input.replaceTelegramBotId : undefined
  const committed = await commitTelegramLink(host, p.updateBot, cred, replace)
  if (committed) {
    const isReconnect =
      existedBefore || committed.hadLink || p.input.replaceTelegramBotId === telegramBotId
    if (!isReconnect) {
      host.applyDefaultSettings(telegramBotId, true)
    } else if (cred.canReadAllGroupMessages !== true) {
      host.applyDefaultSettings(telegramBotId, false)
    }
  }
  return committed
    ? { status: 'connected', bot: committed.status }
    : { status: 'auth_error', error: BOT_TELEGRAM_LINK_LIMIT }
}

const isFatalTokenError = (err: string): boolean =>
  err === 'unauthorized' || err === 'invalid_token'

export async function clearWebhookAndFinishPairing(p: {
  host: TelegramConnectHost
  updateBot: UpdateBotFn
  pairingId: string
  apiBaseUrl?: string
  fetchFn?: typeof fetch
}): Promise<ConnectorTelegramFinishConnectResult> {
  const pending = activePairings.get(p.pairingId)?.pendingWebhook
  if (!pending) {
    return { status: 'auth_error', error: 'pairing_expired' }
  }
  const res = await finishTelegramConnect({
    ...p,
    input: { ...pending, clearExistingWebhook: true }
  })
  if (res.status === 'connected' || (res.status === 'auth_error' && isFatalTokenError(res.error))) {
    cancelTelegramPairing(p.pairingId)
  }
  return res
}

export async function checkTelegramPrivacy(
  host: TelegramHostService,
  telegramBotId: string
): Promise<ConnectorTelegramCheckPrivacyResult> {
  const client = host.getClient(telegramBotId)
  if (!client) {
    return { status: 'auth_error', error: 'not_connected' }
  }
  try {
    const me = await client.getMe()
    const next = {
      canReadAllGroupMessages: Boolean(me.can_read_all_group_messages),
      canJoinGroups: me.can_join_groups !== false,
      hasTopicsEnabled: Boolean(me.has_topics_enabled)
    }
    await host.updateBotMetadata(telegramBotId, next)
    return { status: 'ok', ...next }
  } catch (error) {
    return {
      status: 'auth_error',
      error: error instanceof TelegramApiError ? error.kind : 'check_failed'
    }
  }
}

export function disconnectTelegramBot(
  host: TelegramHostService,
  updateBot: UpdateBotFn,
  botId: string,
  telegramBotId: string,
  /** Throws when the caller may not: asked once, before the login goes; then all of it has to go. */
  requireAccess: () => void
): Promise<void> {
  return inTelegramLinkTurn(telegramBotId, async () => {
    requireAccess()
    // Set up again on another bot, it works there; only the old link here goes.
    const owner = host.getCredential(telegramBotId)?.botId
    if (owner === undefined || owner === botId) {
      await host.detachBot(telegramBotId)
    }
    await updateBot(botId, (saved) => telegramUnlinkEdit(saved, telegramBotId))
  })
}
