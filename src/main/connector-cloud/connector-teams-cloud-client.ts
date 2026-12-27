// A bot's Teams routes on Orca Cloud, for the signed-in Orca account.
import { z } from 'zod'
import {
  BOT_TEAMS_OFF,
  ConnectorBotTeamsResponse,
  ConnectorBotTeamsSetupResponse
} from '#shared/connector-bot-teams-contract'
import { CONNECTOR_PATHS } from '#shared/connectors/connector-cloud-contract'
import { offAnswer } from './bots-cloud-answer'
import type { ConnectorCloud } from './connector-cloud'

const teamsAnswer = offAnswer(BOT_TEAMS_OFF)

export function teamsCloudClient(cloud: Pick<ConnectorCloud, 'call'>) {
  const botTeams = (botId: string): string =>
    `${CONNECTOR_PATHS.bots}/${encodeURIComponent(botId)}/teams`
  return {
    teamsState: async (botId: string) =>
      teamsAnswer(
        await cloud.call(botTeams(botId), undefined, ConnectorBotTeamsResponse, { method: 'GET' })
      ),
    /** Microsoft's sign-in, which starts, resumes or repeats the setup in that person's company. */
    setUpTeams: async (botId: string) =>
      teamsAnswer(
        await cloud.call(`${botTeams(botId)}/setup`, { v: 1 }, ConnectorBotTeamsSetupResponse)
      ),
    removeTeams: async (botId: string, companyId: string) =>
      teamsAnswer(
        await cloud.call(
          `${botTeams(botId)}/${encodeURIComponent(companyId)}`,
          undefined,
          // 204 today; the contract leaves the answer open, so a later body is no failure.
          z.unknown(),
          { method: 'DELETE' }
        )
      )
  }
}
