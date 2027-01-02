// Candidate people directory for Telegram "Who can ask" lookup from local state and group admins.
import type {
  ConnectorTelegramPeopleResult,
  ConnectorTelegramPerson
} from '#shared/connector-bot-telegram-contract'
import { foldSearchText } from '#shared/locale-lowercase-index'
import {
  includesComposedSearchText,
  toSearchWords
} from '#shared/quick-open/quick-open-path-search'
import type { TelegramHostService } from './telegram-host-service'

export async function listTelegramCandidatePeople(
  host: TelegramHostService,
  telegramBotId: string,
  query: string
): Promise<ConnectorTelegramPeopleResult> {
  const byId = new Map<string, ConnectorTelegramPerson>(
    host.stateStore
      .listPeople(telegramBotId)
      .map(({ userId, name, username, app }) => [userId, { userId, name, username, app }])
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
  const searchWords = toSearchWords(query)
  return {
    people: [...byId.values()].filter((p) => {
      if (searchWords.length === 0) {
        return true
      }
      const folded = foldSearchText([p.name, p.username, p.userId].filter(Boolean).join(' '))
      return searchWords.every((word) => includesComposedSearchText(folded, word))
    })
  }
}
