// Setup service for Telegram one-tap pairing, webhook guard, privacy check, candidate people & disconnect.
import { botMemberSource, type Bot } from '../../shared/bot-types'
import {
  extractTelegramBotIdFromToken,
  normalizeTelegramUsername,
  type ConnectorTelegramCheckPrivacyResult,
  type ConnectorTelegramFinishConnectInput,
  type ConnectorTelegramFinishConnectResult,
  type ConnectorTelegramPairingPollResult,
  type ConnectorTelegramPairingStartResult,
  type ConnectorTelegramPeopleResult,
  type ConnectorTelegramPerson
} from '../../shared/connector-bot-telegram-contract'
import { TelegramApiError } from './telegram-api-types'
import { runKeyedSerializedOperation } from '../../shared/concurrency/keyed-serialized-operations'
import { TelegramBotApiClient } from './telegram-bot-api'
import { mergeTelegramAllowlistMembers } from './telegram-direct-send'
import type { TelegramHostService } from './telegram-host-service'
import type { TelegramPairingClient } from './telegram-pairing-client'

type ActivePairing = {
  botId: string
  expiresAt: number
  pendingHandoff?: ConnectorTelegramFinishConnectInput
  pendingWebhook?: ConnectorTelegramFinishConnectInput
  inFlightPoll?: Promise<ConnectorTelegramPairingPollResult>
}

export type UpdateBotFn = (botId: string, updater: (saved: Bot) => Partial<Bot>) => Promise<unknown>
const activePairings = new Map<string, ActivePairing>()

export function clearActiveTelegramPairings(): void {
  activePairings.clear()
}

export function cancelTelegramPairing(pairingId: string): void {
  activePairings.delete(pairingId)
}

export async function startTelegramPairing(
  client: TelegramPairingClient,
  botId: string,
  botName: string,
  now = Date.now()
): Promise<
  { ok: true; value: ConnectorTelegramPairingStartResult } | { ok: false; error: string }
> {
  for (const [id, entry] of activePairings.entries()) {
    if (entry.expiresAt + 60_000 < now && !entry.pendingHandoff) {
      activePairings.delete(id)
    }
  }
  const res = await client.startPairing(botName)
  if (!res.ok) {
    return res
  }
  activePairings.set(res.value.pairingId, { botId, expiresAt: res.value.expiresAt })
  return { ok: true, value: res.value }
}

type PollPairingParams = {
  pairingClient: TelegramPairingClient
  host: TelegramHostService
  updateBot: UpdateBotFn
  pairingId: string
  apiBaseUrl?: string
  fetchFn?: typeof fetch
  now?: number
}

export function pollTelegramPairing(
  p: PollPairingParams
): Promise<ConnectorTelegramPairingPollResult> {
  const session = activePairings.get(p.pairingId)
  if (!session || ((p.now ?? Date.now()) >= session.expiresAt && !session.pendingHandoff)) {
    activePairings.delete(p.pairingId)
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
      activePairings.delete(p.pairingId)
      return { status: 'expired' }
    }
    input = {
      botId: session.botId,
      token: polled.value.token,
      botUsername: polled.value.botUsername,
      ownerUserId: polled.value.ownerUserId,
      ownerName: polled.value.ownerName,
      ownerUsername: polled.value.ownerUsername
    }
    // Cache burned token in memory before local getMe/save so transient errors never orphan the bot.
    session.pendingHandoff = input
  }
  const finished = await finishTelegramConnect({ ...p, input })
  if (finished.status === 'connected') {
    activePairings.delete(p.pairingId)
    return finished
  }
  if (finished.status === 'webhook_conflict') {
    session.pendingWebhook = input
    return finished
  }
  if (finished.error === 'unauthorized' || finished.error === 'invalid_token') {
    activePairings.delete(p.pairingId)
  }
  return { status: 'error', error: finished.error }
}

const connectionOperations = new Map<string, Promise<void>>()

type FinishTelegramConnectParams = {
  host: TelegramHostService
  updateBot: UpdateBotFn
  input: ConnectorTelegramFinishConnectInput
  apiBaseUrl?: string
  fetchFn?: typeof fetch
}

export async function finishTelegramConnect(
  p: FinishTelegramConnectParams
): Promise<ConnectorTelegramFinishConnectResult> {
  const token = p.input.token.trim()
  const telegramBotId = extractTelegramBotIdFromToken(token)
  if (!telegramBotId) {
    return { status: 'auth_error', error: 'invalid_token' }
  }
  return runKeyedSerializedOperation(connectionOperations, telegramBotId, () =>
    connectTelegramBot(p, telegramBotId, token)
  )
}

async function connectTelegramBot(
  p: FinishTelegramConnectParams,
  telegramBotId: string,
  token: string
): Promise<ConnectorTelegramFinishConnectResult> {
  const existing = p.host.getCredential(telegramBotId)
  if (existing && existing.botId !== p.input.botId) {
    return { status: 'auth_error', error: 'telegram_bot_already_linked' }
  }
  const api = new TelegramBotApiClient({ token, apiBaseUrl: p.apiBaseUrl, fetchFn: p.fetchFn })
  let me
  try {
    me = await api.getMe()
    if (String(me.id) !== telegramBotId) {
      return { status: 'auth_error', error: 'invalid_token' }
    }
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
  const status = await p.host.attachBot(cred)
  await p.updateBot(p.input.botId, (saved) => {
    const members = mergeTelegramAllowlistMembers(
      saved.members,
      telegramBotId,
      p.input.ownerUserId,
      p.input.allowedUsers
    )
    return {
      telegramBots: [
        ...(saved.telegramBots ?? []).filter((b) => b.telegramBotId !== telegramBotId),
        {
          telegramBotId,
          botUsername,
          ...(cred.botName ? { botName: cred.botName } : {}),
          ownerTelegramUserId: p.input.ownerUserId,
          ...(p.input.ownerName ? { ownerName: p.input.ownerName } : {}),
          ...(ownerUsername ? { ownerUsername } : {})
        }
      ],
      ...(members ? { members } : {})
    }
  })
  return { status: 'connected', bot: status }
}

const isFatalTokenError = (err: string): boolean =>
  err === 'unauthorized' || err === 'invalid_token'

export async function clearWebhookAndFinishPairing(p: {
  host: TelegramHostService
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
    activePairings.delete(p.pairingId)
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

export async function listTelegramCandidatePeople(
  host: TelegramHostService,
  telegramBotId: string,
  query: string
): Promise<ConnectorTelegramPeopleResult> {
  const byId = new Map<string, ConnectorTelegramPerson>(
    host.stateStore
      .listPeople(telegramBotId)
      .map((p) => [p.userId, { userId: p.userId, name: p.name, username: p.username }])
  )
  const client = host.getClient(telegramBotId)
  if (client) {
    for (const chatId of host.stateStore.listGroupChats(telegramBotId)) {
      for (const a of await client.getChatAdministrators(chatId).catch(() => [])) {
        const uid = String(a.user.id)
        if (!a.user.is_bot && !byId.has(uid)) {
          const name = [a.user.first_name, a.user.last_name].filter(Boolean).join(' ').trim()
          byId.set(uid, {
            userId: uid,
            name: name || (a.user.username ? `@${a.user.username}` : uid),
            username: a.user.username
          })
        }
      }
    }
  }
  const ownerId = host.getCredential(telegramBotId)?.ownerUserId
  if (ownerId) {
    byId.delete(ownerId)
  }
  const q = query.trim().toLowerCase()
  return {
    people: [...byId.values()].filter(
      (p) =>
        !q ||
        p.name.toLowerCase().includes(q) ||
        (p.username?.toLowerCase().includes(q) ?? false) ||
        p.userId.includes(q)
    )
  }
}

export async function disconnectTelegramBot(
  host: TelegramHostService,
  updateBot: UpdateBotFn,
  botId: string,
  telegramBotId: string
): Promise<void> {
  await runKeyedSerializedOperation(connectionOperations, telegramBotId, async () => {
    if (host.getCredential(telegramBotId)?.botId === botId) {
      await host.detachBot(telegramBotId)
    }
    await updateBot(botId, (saved) => ({
      telegramBots: (saved.telegramBots ?? []).filter((b) => b.telegramBotId !== telegramBotId),
      members: (saved.members ?? []).filter(
        (m) => !(botMemberSource(m) === 'telegram' && m.workspaceId === telegramBotId)
      )
    }))
  })
}
