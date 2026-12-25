import type { Bot } from '../../../../../shared/bot-types'
import {
  createConnectorSetupMount,
  type SetupBrowserHandoff
} from '../connectors/connector-setup-mount'

export type DiscordBrowserHandoff = SetupBrowserHandoff

export const discordSetup = createConnectorSetupMount<{ guildId?: string }>()

export const openDiscordSetup = (bot: Bot, guildId?: string): number =>
  discordSetup.open(bot, { guildId })
export const closeDiscordSetup = discordSetup.close
export const useDiscordSetupRequest = discordSetup.useRequest

export function useOwnedDiscordSetup(bot: Bot): (guildId?: string) => void {
  const open = discordSetup.useOwned(bot)
  return (guildId) => open({ guildId })
}
