import { useMemo } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { botTeamsCalls } from '@/lib/bot-connector-host-calls'
import { askOfTeams, useBotTeams } from '@/lib/bots/connectors/bot-teams-state'
import { teamsPeopleFound } from '#shared/bots/access/bot-people-found'
import { botConnectorTitles, teamsTitleParts } from '#shared/bots/connectors/bot-connector-titles'
import { botTeamsCompanies, teamsMembersOf, type Bot, type BotTeamsLink } from '#shared/bot-types'
import { CONNECTOR_CLIENT_LIMITS } from '#shared/connectors/connector-cloud-contract'
import type { BotWhoCanAskService } from '../access/BotWhoCanAskList'
import { botConnectorTitleSeparator } from '../connectors/bot-connector-titles'
import { useBotHostLabel } from '../hosts/use-bot-host-label'
import { teamsCardFace } from './bot-teams-card-face'
import { botTeamsErrorMessage } from './bot-teams-copy'

/** The people of one Microsoft company the owner lets ask the bot in Teams. */
export function useTeamsWhoCanAsk(bot: Bot, link: BotTeamsLink): BotWhoCanAskService {
  const t = useTranslate()
  const hostName = useBotHostLabel(bot.hostId)
  const view = useBotTeams(bot)
  const { reachable, ready, problem, description, company } = teamsCardFace(
    bot,
    link,
    view,
    hostName
  )
  const checked = ready && company.state !== 'unknown'
  const unsure = ready
    ? null
    : view.status === 'loading'
      ? t('bots.teams.setup.checking', 'Checking Teams…')
      : (problem ?? description)
  const { id: botId, hostId, name } = bot
  const { companyId, domain } = link
  const companies = botTeamsCompanies(bot)
  // Named as its row is: two companies of one domain are told apart where access is given too.
  const rowName = botConnectorTitles(
    companies.map((entry) => ({ key: entry.companyId, ...teamsTitleParts(entry, companies) })),
    botConnectorTitleSeparator()
  ).get(companyId)?.name
  return useMemo((): BotWhoCanAskService => {
    const place = t('bots.teams.whoCanAsk.place', '{{name}}’s teams', { name })
    return {
      listed: (members) => teamsMembersOf(members, companyId),
      stamp: { source: 'teams', workspaceId: companyId },
      max: CONNECTOR_CLIENT_LIMITS.maxBotWorkspaceMembers,
      search: async (query) => {
        const found = await askOfTeams(hostId, () =>
          botTeamsCalls(hostId).people({ botId, companyId, query })
        )
        return found.ok ? { ok: true, value: teamsPeopleFound(found.value) } : found
      },
      errorMessage: (code) => botTeamsErrorMessage(code, hostName),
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
          { name }
        )
      }),
      ownerId: null,
      ownerName: null,
      kind: 'teams',
      connector: 'Microsoft Teams',
      workspace: rowName ?? null,
      outsiders: !reachable
        ? null
        : domain
          ? t(
              'bots.teams.whoCanAsk.outsiders',
              'Everyone else at {{company}} gets a private note to ask you.',
              { company: domain }
            )
          : t(
              'bots.teams.whoCanAsk.outsidersUnnamed',
              'Everyone else at your company gets a private note to ask you.'
            ),
      notYet:
        unsure ??
        t(
          'bots.teams.whoCanAsk.notYet',
          'Finish setup first to pick the people who can ask {{name}} in Teams.',
          { name }
        ),
      accessRequests: checked ? { source: 'teams', workspaceId: companyId } : null
    }
  }, [botId, hostId, name, companyId, domain, rowName, checked, reachable, unsure, hostName, t])
}
