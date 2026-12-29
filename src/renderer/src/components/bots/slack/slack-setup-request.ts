import { createConnectorSetupMount } from '../connectors/connector-setup-mount'
import type { Bot } from '../../../../../shared/bot-types'

const slackSetup = createConnectorSetupMount<{ teamId?: string }>()

export const openSlackSetup = (bot: Bot, teamId?: string): number =>
  slackSetup.open(bot, { teamId })
export const closeSlackSetup = slackSetup.close
export const transferSlackSetupToBrowserWorkspace = slackSetup.transferToBrowserWorkspace
export const useSlackSetupRequest = slackSetup.useRequest

export function useOwnedSlackSetup(bot: Bot): (teamId?: string) => void {
  const open = slackSetup.useOwned(bot)
  return (teamId) => open({ teamId })
}
