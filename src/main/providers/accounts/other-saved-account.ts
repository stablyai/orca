import type { OrderedAccountProvider } from '../../../shared/agent-accounts/provider-account-order'
import { hasAccountAfter } from '../../../shared/agent-accounts/next-account-in-order'
import { hostSelectionId } from './host-account-mutation-queue'

type OtherAccountSettings = Parameters<typeof hostSelectionId>[1] & {
  claudeManagedAccounts?: readonly { id: string }[]
  codexManagedAccounts?: readonly { id: string }[]
}

/** Whether another saved account follows the host's, answered once per settings object: settings
 *  updates replace the object (settings-update.ts), so a held chat's republishes never rescan. */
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
      answer = hasAccountAfter(roster, hostSelectionId(provider, settings))
      answers.set(settings, answer)
    }
    return answer
  }
}
