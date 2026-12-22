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
    face.kind === 'connected' ||
    face.kind === 'pending-admin' ||
    face.kind === 'pending-enable' ||
    face.kind === 'missing-send-permission'
  const service =
    app.region === 'feishu'
      ? t('bots.lark.service.feishu', 'Feishu')
      : t('bots.lark.service.lark', 'Lark')
  const tenant = face.live?.tenantName || app.tenantName || null
  const place = tenant || service
  const ownerId = face.live?.ownerOpenId ?? app.ownerOpenId ?? null
  const ownerName = face.live?.ownerName ?? app.ownerName ?? null

  return useMemo((): BotWhoCanAskService => {
    const listedGroupNames = larkMembersOf(bot.members, app.appId)
      .filter((member) => member.kind === 'group')
      .map((member) => member.name || member.id)
    return {
      listed: (members) => larkMembersOf(members, app.appId),
      stamp: { source: 'lark', workspaceId: app.appId },
      max: CONNECTOR_CLIENT_LIMITS.maxBotWorkspaceMembers,
      search: async (query) => {
        const res = await botLarkCalls(bot.hostId).people({ appId: app.appId, query })
        if (!res.ok) {
          return res
        }
        const groups = (res.value.groups ?? []).map((g) => ({
          id: g.chatId,
          name: g.name || g.chatId,
          group: true as const
        }))
        const members = res.value.people.map((p) => ({
          id: p.openId,
          name: p.name || p.openId,
          ...(p.app ? { app: true as const } : {})
        }))
        return {
          ok: true,
          value: {
            members: [...groups, ...members],
            complete: res.value.complete ?? true
          }
        }
      },
      errorMessage: () =>
        t(
          'bots.lark.whoCanAsk.loadFailedWithGroups',
          'Could not load people or groups from {{service}}. Try again.',
          { service }
        ),
      searchPlaceholder: t(
        'bots.lark.whoCanAsk.searchInWithGroups',
        'Search groups or people in {{org}}',
        { org: place }
      ),
      groupsHeading: t('bots.lark.whoCanAsk.groupsHeading', '{{service}} groups', { service }),
      peopleHeading: t('bots.lark.whoCanAsk.peopleIn', 'People in {{org}}', { org: place }),
      addLabel: t('bots.lark.whoCanAsk.addPeopleOrGroups', 'Add people or groups'),
      noMatch: (query) => ({
        title: t(
          'bots.lark.whoCanAsk.noMatchWithGroups',
          'No group or person matching “{{query}}”',
          { query }
        ),
        detail: t(
          'bots.lark.whoCanAsk.noMatchWithGroupsDetail',
          'Groups {{name}} is in and people it has seen in {{org}} appear here.',
          { name: bot.name, org: place }
        )
      }),
      ownerId,
      ownerName,
      kind: 'lark',
      connector: service,
      workspace: tenant,
      outsiders: ready
        ? listedGroupNames.length > 0
          ? t(
              'bots.lark.whoCanAsk.outsidersWithGroups',
              'Everyone else in {{org}} outside {{groups}} is told that only the owner or invited people can ask.',
              { org: place, groups: listedGroupNames.join(', ') }
            )
          : t(
              'bots.lark.whoCanAsk.outsiders',
              'Everyone else in {{org}} is told that only the owner or invited people can ask.',
              { org: place }
            )
        : null,
      notYet: t('bots.lark.whoCanAsk.notYet', 'Reconnect {{service}} to add people from {{org}}.', {
        service,
        org: place
      })
    }
  }, [
    app.appId,
    bot.hostId,
    bot.members,
    bot.name,
    ownerId,
    ownerName,
    place,
    ready,
    service,
    tenant,
    t
  ])
}
