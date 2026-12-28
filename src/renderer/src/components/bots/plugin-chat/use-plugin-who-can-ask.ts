import { useMemo } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { botMembersFrom, type Bot, type BotPluginAccount } from '../../../../../shared/bot-types'
import { CONNECTOR_CLIENT_LIMITS } from '../../../../../shared/connectors/connector-cloud-contract'
import type { BotWhoCanAskService } from '../access/BotWhoCanAskList'

/** Who can ask in a plugin's chat app, shared by its connector card and Who can ask. */
export function usePluginWhoCanAsk(bot: Bot, account: BotPluginAccount): BotWhoCanAskService {
  const t = useTranslate()
  const { id, appName, name } = account
  return useMemo((): BotWhoCanAskService => {
    const notYet = t(
      'bots.pluginChat.whoCanAsk.notYet',
      'People can be added here once they have written to {{name}} in {{app}}.',
      { name: name ?? bot.name, app: appName }
    )
    return {
      listed: (members) =>
        botMembersFrom(members, 'plugin').filter((member) => member.workspaceId === id),
      stamp: { source: 'plugin', workspaceId: id },
      max: CONNECTOR_CLIENT_LIMITS.maxBotWorkspaceMembers,
      search: async () => ({ ok: true, value: { members: [], complete: true } }),
      errorMessage: () => notYet,
      searchPlaceholder: t('bots.whoCanAsk.searchIn', 'Search people in {{workspace}}', {
        workspace: appName
      }),
      peopleHeading: t('bots.whoCanAsk.peopleIn', 'People in {{workspace}}', {
        workspace: appName
      }),
      noMatch: (query) => ({
        title: t('bots.whoCanAsk.noOneNamed', 'No one named “{{query}}” in {{workspace}}', {
          query,
          workspace: appName
        }),
        detail: notYet
      }),
      ownerId: null,
      ownerName: null,
      kind: 'plugin',
      connector: appName,
      workspace: name ?? null,
      outsiders: null,
      notYet
    }
  }, [appName, bot.name, id, name, t])
}
