// Who can ask's lists for Microsoft Teams, one per company, as the desktop's use-teams-who-can-ask builds
// them. Teams is set up on the computer; here each company's people can be added, seen and removed.
import { botTeamsCompanies, teamsMembersOf } from '#shared/bot-types'
import { teamsPeopleFound } from '#shared/bots/access/bot-people-found'
import { botConnectorTitles, teamsTitleParts } from '#shared/bots/connectors/bot-connector-titles'
import type { ConnectorAccessRequest } from '#shared/connector-bot-access-contract'
import { botIsInTeams } from '#shared/connectors/chat-app-registry'
import { CONNECTOR_CLIENT_LIMITS } from '#shared/connectors/connector-cloud-contract'
import { CONNECTOR_SOURCE_NAMES } from '#shared/connectors/external-conversation-link'
import type { Translate } from '../../i18n/mobile-i18n'
import { hostReadClient } from '../../query/host-read-client'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { PhoneBot } from '../core/host-bots-operations'
import { teamsPeopleRead } from './bot-connector-people-operations'
import { slackCall } from './bot-slack-operations'
import { searchError } from './who-can-ask-chat-apps'
import type { WhoCanAskConnector } from './who-can-ask-connectors'

export type TeamsReads = {
  /** The bot's computer finds people in Teams for a phone (BOTS_TEAMS_PEOPLE_RUNTIME_CAPABILITY). */
  canFind: boolean
  /** Its Orca account doesn't have Teams. A company stays saved when Teams is switched off: its people
   *  can then only be seen and removed. */
  off: boolean
}

/** Each company's name, alike everywhere, the last step before access is given too. */
function companyTitlesOf(bot: PhoneBot, separator: string) {
  const companies = botTeamsCompanies(bot)
  return botConnectorTitles(
    companies.map((company) => ({
      key: company.companyId,
      ...teamsTitleParts(company, companies)
    })),
    separator
  )
}

/** Orca Cloud keeps no company's name, so a request from Teams gets it from the bot, as on the desktop. */
export function withTeamsCompanyNames(
  requests: readonly ConnectorAccessRequest[],
  bot: PhoneBot | undefined,
  t: Translate
): readonly ConnectorAccessRequest[] {
  const titles = bot && companyTitlesOf(bot, t('bots.connector.titleSeparator', ' · '))
  return requests.map((request) => ({
    ...request,
    workspaceName: request.workspaceName || titles?.get(request.workspaceId)?.name || ''
  }))
}

export function teamsConnectors({
  client,
  bot,
  hostName,
  t,
  titled,
  separator,
  canFind,
  off
}: {
  client: RpcClient | null
  bot: PhoneBot
  hostName: string
  t: Translate
  titled: (service: string, place: string | null) => string
  separator: string
} & TeamsReads): WhoCanAskConnector[] {
  const companies = botTeamsCompanies(bot)
  const companyTitles = companyTitlesOf(bot, separator)
  const place = t('bots.teams.whoCanAsk.place', '{{name}}’s teams', { name: bot.name })
  const whoCanBeAdded = t(
    'bots.teams.whoCanAsk.noMatchDetail',
    'Only people in a team you share with {{name}} can be added. Anyone else gets a private note to ask you.',
    { name: bot.name }
  )
  const lists = companies.map((company): WhoCanAskConnector => {
    const { companyId } = company
    const name = companyTitles.get(companyId)?.name ?? null
    const ready = botIsInTeams({ teamsCompanies: [company] })
    return {
      key: `teams:${companyId}`,
      kind: 'teams',
      title: titled(CONNECTOR_SOURCE_NAMES.teams, name),
      workspace: name,
      listed: teamsMembersOf(bot.members, companyId),
      stamp: { source: 'teams', workspaceId: companyId },
      max: CONNECTOR_CLIENT_LIMITS.maxBotWorkspaceMembers,
      search:
        client && canFind && !off && ready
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
      ...(canFind || off || !ready ? {} : { needsUpdate: true as const }),
      ...(off ? { off: true as const } : {}),
      checking: false,
      notYet:
        ready || off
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
        detail: whoCanBeAdded
      }),
      emptyHint: {
        title: t('bots.whoCanAsk.noneYet', 'No one else to add yet'),
        detail: whoCanBeAdded
      },
      ownerIds: []
    }
  })
  return off ? lists.filter(({ listed }) => listed.length > 0) : lists
}
