import type { AccountsSnapshot } from './accounts-snapshot'
import type { ProviderKey } from './usage/usage-selectors'

type PlacedAccount = {
  managedAuthRuntime?: 'host' | 'wsl'
  managedHomeRuntime?: 'host' | 'wsl'
  wslDistro?: string | null
}

export type AccountPlace = { runtime: 'host' | 'wsl'; wslDistro: string | null }

/** Where the account's login lives: the computer itself or one of its WSL distros. */
export function accountPlace(account: PlacedAccount): AccountPlace {
  return (account.managedHomeRuntime ?? account.managedAuthRuntime) === 'wsl'
    ? { runtime: 'wsl', wslDistro: account.wslDistro ?? null }
    : { runtime: 'host', wslDistro: null }
}

// Only a Windows computer has accounts in a second place, so its own is Windows.
function placeName({ runtime, wslDistro }: AccountPlace): string {
  return runtime === 'host' ? 'Windows' : wslDistro ? `WSL ${wslDistro}` : 'WSL'
}

/** Names a place while the listed accounts are in more than one; null otherwise. */
export function accountPlaceNames(
  accounts: readonly PlacedAccount[]
): (place: AccountPlace) => string | null {
  const places = new Set(accounts.map((account) => placeName(accountPlace(account)).toLowerCase()))
  return (place) => (places.size > 1 ? placeName(place) : null)
}

/** The place whose System default login the row shows and selects; null when those two differ. */
export function systemDefaultPlace(
  { rateLimits }: Pick<AccountsSnapshot, 'rateLimits'>,
  provider: ProviderKey
): AccountPlace | null {
  if (provider === 'codex') {
    return rateLimits.codexTarget
  }
  // Selecting Claude's System default always means the computer's own.
  return rateLimits.claudeTarget.runtime === 'host' ? rateLimits.claudeTarget : null
}
