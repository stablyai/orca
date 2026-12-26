// Sharing on for this window, as main says it for an account that has it, through the real catalog.
import type { SharedBotHostsState } from '../../../../../shared/bots/shared-with-me/shared-bot-hosts'
import { installSharedBotHostCatalog, sharedBotHostsAnswered } from './shared-bot-host-catalog'

/** Says sharing is on (or `state`); returns the uninstall, which says nothing is known again. */
export async function offerTeamSharing(
  state: SharedBotHostsState = { hosts: [], sharing: true }
): Promise<{ stop: () => void; publish: (next: SharedBotHostsState) => void }> {
  let changed: (next: SharedBotHostsState) => void = () => {}
  const api = window.api
  window.api = {
    ...api,
    sharedBotHosts: {
      list: async () => state,
      onChanged: (callback) => {
        changed = callback
        return () => {
          changed = () => {}
        }
      },
      sendAgain: async () => false,
      accept: async () => false,
      decline: async () => false
    }
  }
  const stop = installSharedBotHostCatalog()
  await sharedBotHostsAnswered()
  window.api = api
  return { stop, publish: (next) => changed(next) }
}
