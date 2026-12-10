import { readHostBots } from '@/lib/bot-catalog'
import type { Bot } from '../../../../shared/bot-types'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { openBotConnectorsTab } from './bot-settings-open'

/** The sign-in shows beside the bot's Connectors tab; from Settings it starts only once its discard check approves. */
export function showSignInBesidePage(
  hostId: ExecutionHostId,
  bot: Bot | null,
  startSignIn: () => void
): void {
  const target = bot ?? readHostBots(hostId)[0]
  if (target) {
    // Starts whether or not the page opened, as without Settings: only Cancel holds it back.
    openBotConnectorsTab(target, undefined, startSignIn)
  } else {
    startSignIn()
  }
}
