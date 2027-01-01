import { useMemo } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { botWeComCalls } from '@/lib/bot-connector-host-calls'
import { botMemberSource, type Bot } from '#shared/bot-types'
import { wecomPeopleFound } from '#shared/bots/access/bot-people-found'
import { CONNECTOR_CLIENT_LIMITS } from '#shared/connectors/connector-cloud-contract'
import type { BotWhoCanAskService } from '../access/BotWhoCanAskList'

export function useWeComWhoCanAsk(
  bot: Bot,
  target: { botWid: string; ownerWeComUserId?: string; ownerName?: string },
  ready: boolean,
  options: { includeGroups?: boolean } = {}
): BotWhoCanAskService {
  const t = useTranslate()
  const { botWid, ownerWeComUserId, ownerName } = target
  const serviceName = t('bots.wecom.serviceName', 'WeCom')
  const live = ready
  const includeGroups = Boolean(options.includeGroups)

  return useMemo((): BotWhoCanAskService => {
    const service: BotWhoCanAskService = {
      listed: (members) =>
        members.filter(
          (m) =>
            botMemberSource(m) === 'wecom' &&
            m.workspaceId === botWid &&
            (includeGroups || m.kind !== 'group')
        ),
      stamp: { source: 'wecom', workspaceId: botWid },
      max: CONNECTOR_CLIENT_LIMITS.maxBotWorkspaceMembers,
      search: async (query) => {
        const res = await botWeComCalls(bot.hostId).people({ botWid, query })
        return res.ok ? { ok: true, value: wecomPeopleFound(res.value, includeGroups) } : res
      },
      errorMessage: () =>
        includeGroups
          ? t(
              'bots.lark.whoCanAsk.loadFailedWithGroups',
              'Could not load people or groups from {{service}}. Try again.',
              { service: serviceName }
            )
          : t('bots.wecom.whoCanAsk.loadFailed', 'Could not load people from WeCom. Try again.'),
      searchPlaceholder: includeGroups
        ? t('bots.lark.whoCanAsk.searchInWithGroups', 'Search groups or people in {{org}}', {
            org: serviceName
          })
        : t('bots.wecom.whoCanAsk.search', 'Search WeCom people or user IDs'),
      peopleHeading: t('bots.wecom.whoCanAsk.heading', 'People in WeCom'),
      groupsHeading: t('bots.wecom.whoCanAsk.groupsHeading', 'WeCom groups'),
      addLabel: includeGroups
        ? t('bots.lark.whoCanAsk.addPeopleOrGroups', 'Add people or groups')
        : t('bots.wecom.whoCanAsk.addPeople', 'Add people'),
      noMatch: (query) =>
        includeGroups
          ? {
              title: t(
                'bots.lark.whoCanAsk.noMatchWithGroups',
                'No group or person matching “{{query}}”',
                { query }
              ),
              detail: t(
                'bots.wecom.whoCanAsk.noMatchDetail',
                'People {{name}} has seen in WeCom appear here. Ask them to send a message to the bot first.',
                { name: bot.name }
              )
            }
          : {
              title: t('bots.wecom.whoCanAsk.noMatch', 'No person matching “{{query}}”', { query }),
              detail: t(
                'bots.wecom.whoCanAsk.noMatchDetail',
                'People {{name}} has seen in WeCom appear here. Ask them to send a message to the bot first.',
                { name: bot.name }
              )
            },
      idleHint: {
        title: t('bots.wecom.whoCanAsk.idleTitle', 'Find people by name or user ID'),
        detail: includeGroups
          ? t(
              'bots.wecom.whoCanAsk.idleDetailOnPage',
              'People and groups you have chatted with appear here. To add someone or a group not listed, add them by ID on the WeCom connector page.'
            )
          : t(
              'bots.wecom.whoCanAsk.idleDetail',
              'People you have chatted with appear here. To add someone not listed, choose UserID or ChatID below “Add by WeCom UserID or group ChatID” and enter the ID.'
            )
      },
      ownerId: ownerWeComUserId || null,
      ownerName: ownerName || null,
      kind: 'wecom',
      connector: serviceName,
      workspace: botWid,
      outsiders: live
        ? t(
            'bots.wecom.whoCanAsk.outsiders',
            'Anyone else gets a polite reply to ask you. In groups, members must mention @the bot.'
          )
        : null,
      notYet: t('bots.wecom.whoCanAsk.notYet', 'Reconnect WeCom to add people.')
    }
    return service
  }, [
    bot.hostId,
    bot.name,
    botWid,
    includeGroups,
    live,
    ownerName,
    ownerWeComUserId,
    serviceName,
    t
  ])
}
