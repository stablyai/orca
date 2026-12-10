import { readHostBots } from '@/lib/bot-catalog'
import type { Bot } from '../../../../shared/bot-types'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { openBotConnectorsTab } from './bot-settings-open'

/**
 * The sign-in moves to a bot's Connectors tab first, then `startSignIn` runs. From Settings the
 * browser page leaves Settings; from a chat the setup dialog closes. The tab keeps the code, the
 * failure, and Cancel in view either way. From Settings both wait for its discard check, so Cancel
 * starts no sign-in; otherwise they run right away.
 */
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
