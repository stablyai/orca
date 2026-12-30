import { resolveRuntimeSelection } from '#shared/agent-accounts/runtime-selection'
import type {
  ClaudeManagedAccountRuntimeSelection,
  ClaudeRateLimitAccountsState,
  CodexManagedAccountRuntimeSelection,
  CodexRateLimitAccountsState
} from '../../../../shared/agent-accounts/managed-account-types'

type ProviderAccount =
  | ClaudeRateLimitAccountsState['accounts'][number]
  | CodexRateLimitAccountsState['accounts'][number]

type ProviderAccountSelection = {
  activeAccountId: string | null
  activeAccountIdsByRuntime?:
    | ClaudeManagedAccountRuntimeSelection
    | CodexManagedAccountRuntimeSelection
}

export type ProviderAccountRuntimeView = {
  runtime: 'host' | 'wsl'
  wslDistro?: string | null
}

// Share the WSL default sentinel between distro selection and active-account resolution.
export const WSL_DEFAULT_DISTRO_KEY = '__default__'

export function getProviderAccountRuntime(account: ProviderAccount): {
  runtime: 'host' | 'wsl'
  wslDistro: string | null
} {
  const runtime =
    'authMethod' in account
      ? (account.managedAuthRuntime ?? 'host')
      : (account.managedHomeRuntime ?? 'host')
  return {
    runtime,
    wslDistro: account.wslDistro ?? null
  }
}

export function getProviderAccountSelectionForView(
  selection: ProviderAccountSelection,
  runtime: ProviderAccountRuntimeView
): string | null | undefined {
  if (runtime.runtime === 'host') {
    return selection.activeAccountIdsByRuntime?.host ?? selection.activeAccountId ?? null
  }
  const result = resolveRuntimeSelection(
    selection.activeAccountIdsByRuntime ?? { host: null, wsl: {} },
    { runtime: 'wsl', wslDistro: runtime.wslDistro ?? null }
  )
  return result.kind === 'selected' ? result.accountId : undefined
}

export function getProviderAccountActiveIdForView(
  selection: ProviderAccountSelection,
  runtime: ProviderAccountRuntimeView
): string | null {
  return getProviderAccountSelectionForView(selection, runtime) ?? null
}

export function providerAccountMatchesView(
  account: ProviderAccount,
  runtime: ProviderAccountRuntimeView,
  options: {
    remoteOwner: boolean
    ownerPlatform: NodeJS.Platform | null
  }
): boolean {
  const accountView = getProviderAccountRuntime(account)

  if (options.remoteOwner) {
    // Account rosters belong to the runtime owner; Windows runtimes own both host and WSL slots.
    return options.ownerPlatform === 'win32' || accountView.runtime !== 'wsl'
  }
  if (runtime.runtime === 'host') {
    return accountView.runtime !== 'wsl'
  }
  if (accountView.runtime !== 'wsl') {
    return false
  }
  return runtime.wslDistro
    ? accountView.wslDistro?.toLowerCase() === runtime.wslDistro?.toLowerCase()
    : true
}

export function providerAccountIsActiveInView(
  account: ProviderAccount,
  selection: ProviderAccountSelection,
  runtime: ProviderAccountRuntimeView,
  options: {
    remoteOwner: boolean
  }
): boolean {
  if (options.remoteOwner) {
    // Remote Windows combines slots; resolve Active from each account’s runtime rather than host-view filtering.
    return (
      getProviderAccountActiveIdForView(selection, getProviderAccountRuntime(account)) ===
      account.id
    )
  }
  return getProviderAccountActiveIdForView(selection, runtime) === account.id
}
