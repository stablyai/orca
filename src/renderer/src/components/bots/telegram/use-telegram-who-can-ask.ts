import { useMemo } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { botTelegramCalls } from '@/lib/bot-connector-host-calls'
import { useBotTelegram } from '@/lib/bot-telegram-state'
import { botMemberSource, type Bot, type BotTelegramLink } from '../../../../../shared/bot-types'
import { CONNECTOR_CLIENT_LIMITS } from '../../../../../shared/connectors/connector-cloud-contract'
import type { BotWhoCanAskService } from '../BotWhoCanAskList'
import { telegramCardFace } from './bot-telegram-card-face'

/** A bot's Telegram link › People with access, shared by its connector card and Who can ask. */
export function useTelegramWhoCanAsk(bot: Bot, link: BotTelegramLink): BotWhoCanAskService {
  const t = useTranslate()
  const view = useBotTelegram(bot.hostId)
  const face = telegramCardFace(link, view)
  const ready = face.kind === 'connected' || face.kind === 'privacy-on'
  const ownerId = face.live?.ownerTelegramUserId ?? link.ownerTelegramUserId ?? null
  const ownerUsername = face.live?.ownerUsername ?? link.ownerUsername
  const ownerName = ownerUsername
    ? `@${ownerUsername.replace(/^@+/, '')}`
    : (face.live?.ownerName ?? link.ownerName ?? null)

  return useMemo(
    (): BotWhoCanAskService => ({
      listed: (members) =>
        members.filter(
          (m) => botMemberSource(m) === 'telegram' && m.workspaceId === link.telegramBotId
        ),
      stamp: { source: 'telegram', workspaceId: link.telegramBotId },
      max: CONNECTOR_CLIENT_LIMITS.maxBotWorkspaceMembers,
      search: async (query) => {
        const res = await botTelegramCalls(bot.hostId).people({
          telegramBotId: link.telegramBotId,
          query
        })
        if (!res.ok) {
          return res
        }
        return {
          ok: true,
          value: {
            members: res.value.people.map((p) => ({
              id: p.userId,
              name: p.name,
              ...(p.username ? { handle: `@${p.username.replace(/^@+/, '')}` } : {})
            })),
            complete: true
          }
        }
      },
      errorMessage: () =>
        t('bots.telegram.whoCanAsk.loadFailed', 'Could not load people from Telegram. Try again.'),
      searchPlaceholder: t('bots.telegram.whoCanAsk.search', 'Search people in Telegram'),
      peopleHeading: t('bots.telegram.whoCanAsk.heading', 'People in Telegram'),
      addLabel: t('bots.whoCanAsk.addPeople', 'Add people'),
      noMatch: (query) => ({
        title: t('bots.telegram.whoCanAsk.noMatch', 'No person matching “{{query}}”', { query }),
        detail: t(
          'bots.telegram.whoCanAsk.noMatchDetail',
          'People {{name}} has seen in Telegram appear here. Ask them to send a message in a shared group or DM first.',
          { name: bot.name }
        )
      }),
      ownerId,
      ownerName,
      kind: 'telegram',
      connector: t('bots.telegram.serviceName', 'Telegram'),
      workspace: face.handle,
      outsiders: ready
        ? t('bots.telegram.whoCanAsk.outsiders', 'Anyone else gets a polite reply to ask you.')
        : null,
      notYet: t('bots.telegram.whoCanAsk.notYet', 'Reconnect Telegram to add people.')
    }),
    [bot.hostId, bot.name, face.handle, link.telegramBotId, ownerId, ownerName, ready, t]
  )
}
