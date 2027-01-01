import { BOT_MAX_CONNECTOR_WORKSPACES, botTeamsCompanies, type Bot } from '#shared/bot-types'
import { createConnectorSetupMount } from '../connectors/connector-setup-mount'

type TeamsUpdate = { oldName: boolean; files: boolean }
type TeamsRequest = {
  companyId?: string
  /** Shown in place of the setup: what a disconnect left for the company's admin. */
  left?: { adminUrl: string; domain: string | undefined }
  /** Shown in place of the setup: the file of today for `companyId`, and what it is for. */
  update?: TeamsUpdate
}

export const teamsSetup = createConnectorSetupMount<TeamsRequest>()

/** Opens Teams setup at the app root: on `companyId`, else for a company the bot isn't in yet. */
export const openTeamsSetup = (bot: Bot, companyId?: string): number =>
  teamsSetup.open(bot, companyId ? { companyId } : {})

/** Shows how a company's admin updates the bot there. */
export const openTeamsUpdate = (bot: Bot, companyId: string, update: TeamsUpdate): number =>
  teamsSetup.open(bot, { companyId, update })

/** Shows what a disconnect left; its row is gone by then, so it opens at the app root too. */
export const openTeamsLeftover = (bot: Bot, left: NonNullable<TeamsRequest['left']>): number =>
  teamsSetup.open(bot, { left })

/** Whether a record keeps another company; the host saves none past it. */
export const hasTeamsRoom = (bot: Bot): boolean =>
  botTeamsCompanies(bot).length < BOT_MAX_CONNECTOR_WORKSPACES
