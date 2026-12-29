// Who can ask's lists for Microsoft Teams, one per company, as the desktop's use-teams-who-can-ask builds
// them. Teams is set up on the computer; here each company's people can be added, seen and removed.
import { botTeamsCompanies, teamsMembersOf } from '../../../../src/shared/bot-types'
import { teamsPeopleFound } from '../../../../src/shared/bots/access/bot-people-found'
import { botConnectorTitles } from '../../../../src/shared/bots/connectors/bot-connector-titles'
import { botIsInTeams } from '../../../../src/shared/connectors/chat-app-registry'
import { CONNECTOR_CLIENT_LIMITS } from '../../../../src/shared/connectors/connector-cloud-contract'
import { CONNECTOR_SOURCE_NAMES } from '../../../../src/shared/connectors/external-conversation-link'
import type { Translate } from '../../i18n/mobile-i18n'
import { hostReadClient } from '../../query/host-read-client'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { PhoneBot } from '../core/host-bots-operations'
import { teamsPeopleRead } from './bot-connector-people-operations'
import { slackCall } from './bot-slack-operations'
import { searchError } from './who-can-ask-chat-apps'
import type { WhoCanAskConnector } from './who-can-ask-connectors'

export function teamsConnectors({
  client,
  bot,
  hostName,
  t,
  titled,
  separator,
  canFind
}: {
  client: RpcClient | null
  bot: PhoneBot
  hostName: string
  t: Translate
  titled: (service: string, place: string | null) => string
  separator: string
  canFind: boolean
}): WhoCanAskConnector[] {
  const companies = botTeamsCompanies(bot)
  const companyTitles = botConnectorTitles(
    companies.map(({ companyId: key, domain }) => ({
      key,
      service: CONNECTOR_SOURCE_NAMES.teams,
      // One name for two companies tells neither apart; their ids do.
      place: companies.filter((other) => other.domain === domain).length === 1 ? domain : null,
      hints: [key]
    })),
    separator
  )
  const place = t('bots.teams.whoCanAsk.place', '{{name}}’s teams', { name: bot.name })
  return companies.map((company): WhoCanAskConnector => {
    const { companyId, domain = null } = company
    const ready = botIsInTeams({ teamsCompanies: [company] })
    return {
      key: `teams:${companyId}`,
      kind: 'teams',
      title: titled(CONNECTOR_SOURCE_NAMES.teams, companyTitles.get(companyId)?.name ?? null),
      workspace: domain,
      listed: teamsMembersOf(bot.members, companyId),
      stamp: { source: 'teams', workspaceId: companyId },
      max: CONNECTOR_CLIENT_LIMITS.maxBotWorkspaceMembers,
      search:
        client && canFind && ready
          ? async (query) => {
              const found = await slackCall(
                () =>
                  teamsPeopleRead.request(hostReadClient(client), {
                    botId: bot.id,
                    companyId,
                    query
                  }),
                teamsPeopleRead.interpret
              )
              return found.ok ? { ok: true, value: teamsPeopleFound(found.value) } : found
            }
          : null,
      ...(canFind ? {} : { needsUpdate: true as const }),
      checking: false,
      notYet: ready
        ? ''
        : t(
            'bots.teams.whoCanAsk.notYet',
            'Finish setup first to pick the people who can ask {{name}} in Teams.',
            { name: bot.name }
          ),
      errorMessage: (code) => searchError(code, CONNECTOR_SOURCE_NAMES.teams, hostName, t),
      searchPlaceholder: t('bots.whoCanAsk.searchIn', 'Search people in {{workspace}}', {
        workspace: place
      }),
      peopleHeading: t('bots.whoCanAsk.peopleIn', 'People in {{workspace}}', { workspace: place }),
      noMatch: (query) => ({
        title: t('bots.whoCanAsk.noOneNamed', 'No one named “{{query}}” in {{workspace}}', {
          query,
          workspace: place
        }),
        detail: t(
          'bots.teams.whoCanAsk.noMatchDetail',
          'Only people in a team you share with {{name}} can be added. Anyone else gets a private note to ask you.',
          { name: bot.name }
        )
      }),
      ownerIds: []
    }
  })
}
