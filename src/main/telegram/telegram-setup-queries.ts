// Privacy check and candidate-people lookup queries for connected Telegram bots.
import type {
  ConnectorTelegramCheckPrivacyResult,
  ConnectorTelegramPeopleResult,
  ConnectorTelegramPerson
} from '../../shared/connector-bot-telegram-contract'
import { TelegramApiError } from './telegram-api-types'
import type { TelegramHostService } from './telegram-host-service'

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
