import { BOT_MAX_CONNECTOR_WORKSPACES, botTeamsCompanies, type Bot } from '#shared/bot-types'
import { createConnectorSetupMount } from '../connectors/connector-setup-mount'

export const teamsSetup = createConnectorSetupMount<{ companyId?: string }>()

/** Opens Teams setup at the app root: on `companyId`, else for a company the bot isn't in yet. */
export const openTeamsSetup = (bot: Bot, companyId?: string): number =>
  teamsSetup.open(bot, companyId ? { companyId } : {})

/** Whether a record keeps another company; the host saves none past it. */
export const hasTeamsRoom = (bot: Bot): boolean =>
  botTeamsCompanies(bot).length < BOT_MAX_CONNECTOR_WORKSPACES
