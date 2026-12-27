import type { OrderedAccountProvider } from '../../../shared/agent-accounts/provider-account-order'
import {
  hasSwitchDestination,
  type SwitchDestinationAccount
} from '../../../shared/agent-accounts/switch-destination'
import { readPausedAccountIds, type PausedAccounts } from '../../../shared/settings/paused-accounts'
import { hostSelectionId } from './host-account-mutation-queue'

type OtherAccountSettings = Parameters<typeof hostSelectionId>[1] & {
  claudeManagedAccounts?: readonly SwitchDestinationAccount[]
  codexManagedAccounts?: readonly SwitchDestinationAccount[]
  pausedAccounts?: PausedAccounts
}

/** Whether another saved account could take over the host's, answered once per settings object:
 *  settings updates replace the object (settings-update.ts), so a held chat's republishes never rescan. */
export function createOtherSavedAccountCheck(
  provider: OrderedAccountProvider
): (settings: OtherAccountSettings) => boolean {
  const answers = new WeakMap<OtherAccountSettings, boolean>()
  return (settings) => {
    let answer = answers.get(settings)
    if (answer === undefined) {
      const roster =
        (provider === 'claude' ? settings.claudeManagedAccounts : settings.codexManagedAccounts) ??
        []
      answer = hasSwitchDestination(
        roster,
        hostSelectionId(provider, settings),
        readPausedAccountIds(settings, provider)
      )
      answers.set(settings, answer)
    }
    return answer
  }
}
