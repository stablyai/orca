import { useMemo } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { botLarkCalls } from '@/lib/bot-lark-calls'
import { useBotLark } from '@/lib/bot-lark-state'
import { larkMembersOf, type Bot, type BotLarkApp } from '../../../../../shared/bot-types'
import { CONNECTOR_CLIENT_LIMITS } from '../../../../../shared/connectors/connector-cloud-contract'
import type { BotWhoCanAskService } from '../BotWhoCanAskList'
import { larkCardFace } from './bot-lark-card-face'

/** A bot's Feishu/Lark app › People with access, shared by its connector card and Who can ask. */
export function useLarkWhoCanAsk(bot: Bot, app: BotLarkApp): BotWhoCanAskService {
  const t = useTranslate()
  const view = useBotLark(bot.hostId)
  const face = larkCardFace(app, view)
  const ready =
    face.kind === 'connected' || face.kind === 'pending-admin' || face.kind === 'pending-enable'
  const service =
    app.region === 'feishu'
      ? t('bots.lark.service.feishu', 'Feishu')
      : t('bots.lark.service.lark', 'Lark')
  const tenant = face.live?.tenantName || app.tenantName || null
  const place = tenant || service
  const ownerId = face.live?.ownerOpenId ?? app.ownerOpenId ?? null
  const ownerName = face.live?.ownerName ?? app.ownerName ?? null

  return useMemo(
    (): BotWhoCanAskService => ({
      listed: (members) => larkMembersOf(members, app.appId),
      stamp: { source: 'lark', workspaceId: app.appId },
      max: CONNECTOR_CLIENT_LIMITS.maxBotWorkspaceMembers,
      search: async (query) => {
        const res = await botLarkCalls(bot.hostId).people({ appId: app.appId, query })
        if (!res.ok) {
          return res
        }
        return {
          ok: true,
          value: {
            members: res.value.people.map((p) => ({ id: p.openId, name: p.name || p.openId })),
            complete: true
          }
        }
      },
      errorMessage: () =>
        t('bots.lark.whoCanAsk.loadFailed', 'Could not load people from {{service}}. Try again.', {
          service
        }),
      searchPlaceholder: t('bots.lark.whoCanAsk.searchIn', 'Search people in {{org}}', {
        org: place
      }),
      peopleHeading: t('bots.lark.whoCanAsk.peopleIn', 'People in {{org}}', { org: place }),
      addLabel: t('bots.whoCanAsk.addPeople', 'Add people'),
      noMatch: (query) => ({
        title: t('bots.lark.whoCanAsk.noMatch', 'No person matching “{{query}}”', { query }),
        detail: t(
          'bots.lark.whoCanAsk.noMatchDetail',
          'People {{name}} has seen in {{org}} appear here.',
          { name: bot.name, org: place }
        )
      }),
      ownerId,
      ownerName,
      kind: 'lark',
      connector: service,
      workspace: tenant,
      outsiders: ready
        ? t(
            'bots.lark.whoCanAsk.outsiders',
            'Everyone else in {{org}} is told that only the owner or invited people can ask.',
            { org: place }
          )
        : null,
      notYet: t('bots.lark.whoCanAsk.notYet', 'Reconnect {{service}} to add people from {{org}}.', {
        service,
        org: place
      })
    }),
    [app.appId, bot.hostId, bot.name, ownerId, ownerName, place, ready, service, tenant, t]
  )
}
