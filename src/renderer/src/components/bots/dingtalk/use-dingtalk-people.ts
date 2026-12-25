import { useMemo } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { botDingTalkCalls, useBotDingTalk } from '@/lib/bot-dingtalk-state'
import { BOT_MAX_MEMBERS, type Bot } from '../../../../../shared/bot-types'
import type { DingTalkConnectorState } from '../../../../../shared/connector-bot-dingtalk-contract'
import type { BotWhoCanAskService } from '../access/BotWhoCanAskList'

export function useDingTalkPeople(
  bot: Bot,
  supplied?: DingTalkConnectorState
): BotWhoCanAskService {
  const t = useTranslate()
  const clientId = bot.dingtalkApp?.clientId
  const view = useBotDingTalk(bot.hostId, !supplied && Boolean(clientId))
  const app =
    supplied ??
    (view.status === 'ready'
      ? view.apps.find((entry) => entry.botId === bot.id && entry.clientId === clientId)
      : undefined)
  const ownerId = app?.ownerStaffId ?? null
  const ownerName = app?.ownerName ?? null
  return useMemo<BotWhoCanAskService>(
    () => ({
      listed: (members) =>
        members.filter((member) => member.source === 'dingtalk' && member.workspaceId === clientId),
      stamp: { source: 'dingtalk', workspaceId: clientId },
      max: BOT_MAX_MEMBERS,
      search: async (query) => {
        if (!clientId || !ownerId) {
          return { ok: true, value: { members: [], complete: true } }
        }
        const result = await botDingTalkCalls(bot.hostId).people(clientId, query)
        if (!result.ok) {
          return result
        }
        return {
          ok: true,
          value: {
            members: result.value.people.map(({ staffId, name }) => ({ id: staffId, name })),
            complete: true
          }
        }
      },
      searchPlaceholder: t('bots.dingtalk.peopleSearch', 'Search people in DingTalk'),
      peopleHeading: t('bots.dingtalk.peopleHeading', 'People in DingTalk'),
      noMatch: () => ({
        title: t('bots.dingtalk.peopleEmpty', 'No people found'),
        detail: t(
          'bots.dingtalk.peopleHint',
          'Ask a teammate to message the robot or @mention it in a group. They’ll appear here automatically. With directory access, you can also search by name.'
        )
      }),
      errorMessage: () =>
        t('bots.dingtalk.peopleError', 'Could not load DingTalk members. Try again.'),
      ownerId,
      ownerName,
      kind: 'dingtalk',
      connector: t('bots.dingtalk.name', 'DingTalk'),
      workspace: null,
      outsiders: ownerId ? t('bots.dingtalk.ownerOnly', 'Added people can ask.') : null,
      notYet: t('bots.dingtalk.pairOwner', 'Pair owner')
    }),
    [bot.hostId, clientId, ownerId, ownerName, t]
  )
}
