// A bot's Teams routes on Orca Cloud, for the signed-in Orca account.
import {
  BOT_TEAMS_OFF,
  BOT_TEAMS_OWNER_SETS_UP,
  ConnectorBotTeamsFileResponse,
  ConnectorBotTeamsNameResponse,
  ConnectorBotTeamsPeopleResponse,
  ConnectorBotTeamsRemoveResponse,
  ConnectorBotTeamsResponse,
  ConnectorBotTeamsSetupResponse
} from '#shared/connector-bot-teams-contract'
import { CONNECTOR_PATHS } from '#shared/connectors/connector-cloud-contract'
import { ConnectorConnectStartSchema } from '../../../cloud/packages/connector-contract/src/connect-messages'
import { ConnectorBotTeamsSetupRequestSchema } from '../../../cloud/packages/connector-contract/src/teams-messages'
import { offAnswer } from './bots-cloud-answer'
import type { ConnectorCloud } from './connector-cloud'
import { connectStartFields, type ConnectStartOptions } from './connector-connect-start'

export const teamsAnswer = offAnswer(BOT_TEAMS_OFF)
// A cloud with Teams but from before this route: nobody can say, and Teams stays on.
const noRouteAnswer = offAnswer('unanswered')

export function teamsCloudClient(cloud: Pick<ConnectorCloud, 'call'>) {
  const botTeams = (botId: string): string =>
    `${CONNECTOR_PATHS.bots}/${encodeURIComponent(botId)}/teams`
  const inCompany = (botId: string, companyId: string): string =>
    `${botTeams(botId)}/${encodeURIComponent(companyId)}`
  return {
    teamsState: async (botId: string) =>
      teamsAnswer(
        await cloud.call(botTeams(botId), undefined, ConnectorBotTeamsResponse, { method: 'GET' })
      ),
    /** Microsoft's sign-in, which starts, resumes or repeats the setup in that person's company. */
    setUpTeams: async (botId: string, options: ConnectStartOptions) =>
      teamsAnswer(
        await cloud.call(
          `${botTeams(botId)}/setup`,
          ConnectorBotTeamsSetupRequestSchema.parse(connectStartFields(options)),
          ConnectorBotTeamsSetupResponse
        )
      ),
    /** The same for a teammate of a shared bot. Never `setup` in its place: that one links whoever signs in
     *  as the owner. */
    setUpTeamsAsTeammate: async (botId: string, options: ConnectStartOptions) =>
      offAnswer(BOT_TEAMS_OWNER_SETS_UP)(
        await cloud.call(
          `${botTeams(botId)}/teammate-setup`,
          ConnectorBotTeamsSetupRequestSchema.parse(connectStartFields(options)),
          ConnectorBotTeamsSetupResponse
        )
      ),
    removeTeams: async (botId: string, companyId: string) =>
      teamsAnswer(
        await cloud.call(inCompany(botId, companyId), undefined, ConnectorBotTeamsRemoveResponse, {
          method: 'DELETE'
        })
      ),
    /** The app for the company's Teams admin to upload, as the cloud makes it at this moment. */
    teamsFile: async (botId: string, companyId: string) =>
      teamsAnswer(
        await cloud.call(
          `${inCompany(botId, companyId)}/file`,
          undefined,
          ConnectorBotTeamsFileResponse,
          { method: 'GET' }
        )
      ),
    teamsName: async (botId: string, companyId: string) =>
      noRouteAnswer(
        await cloud.call(
          `${inCompany(botId, companyId)}/name`,
          undefined,
          ConnectorBotTeamsNameResponse,
          { method: 'GET' }
        )
      ),
    // What is typed goes in the body: addresses are in the cloud's request log.
    teamsPeople: async (botId: string, companyId: string, query: string) =>
      noRouteAnswer(
        await cloud.call(
          `${inCompany(botId, companyId)}/people`,
          { q: query },
          ConnectorBotTeamsPeopleResponse
        )
      ),
    /** Microsoft's sign-in for "Link Orca account", which links only the person the link was made for. */
    linkTeamsPerson: async (pressed: string, options: ConnectStartOptions) =>
      teamsAnswer(
        await cloud.call(
          `${CONNECTOR_PATHS.teams}/connect`,
          { ...connectStartFields(options), pressed },
          ConnectorConnectStartSchema
        )
      )
  }
}
