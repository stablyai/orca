import type { OrderedAccountProvider } from '../../../shared/agent-accounts/provider-account-order'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import {
  dismissAutomaticAccountSwitchCuts,
  type AutomaticAccountSwitchSettings
} from '../../../shared/settings/host-owned-settings'

type FloorSettings = Pick<AutomaticAccountSwitchSettings, 'automaticAccountSwitchFloors'>
type HostSelectionSettings = Partial<
  Pick<
    GlobalSettings,
    | 'activeClaudeManagedAccountId'
    | 'activeClaudeManagedAccountIdsByRuntime'
    | 'activeCodexManagedAccountId'
    | 'activeCodexManagedAccountIdsByRuntime'
  >
>

export function hostSelectionId(
  provider: OrderedAccountProvider,
  settings: HostSelectionSettings
): string | null {
  return provider === 'claude'
    ? (settings.activeClaudeManagedAccountIdsByRuntime?.host ??
        settings.activeClaudeManagedAccountId ??
        null)
    : (settings.activeCodexManagedAccountIdsByRuntime?.host ??
        settings.activeCodexManagedAccountId ??
        null)
}

/** Runs a person's account change (pick, add, sign in again, remove). When it leaves the host on
 *  another account, quota stops up to then no longer switch it: only a later stop may override
 *  what the person chose. The automatic switch's own select must not run through this. */
export async function dismissQuotaStopsWhenPersonMovesHostAccount<T>(
  provider: OrderedAccountProvider,
  store: {
    getSettings: () => HostSelectionSettings & FloorSettings
    updateSettings: (patch: FloorSettings) => unknown
  },
  change: () => Promise<T>
): Promise<T> {
  const before = hostSelectionId(provider, store.getSettings())
  try {
    return await change()
  } finally {
    const settings = store.getSettings()
    if (hostSelectionId(provider, settings) !== before) {
      store.updateSettings(dismissAutomaticAccountSwitchCuts(settings, [provider]))
    }
  }
}
