import type {
  ClaudeManagedAccountRuntimeSelection,
  ClaudeRateLimitAccountsState,
  CodexManagedAccountRuntimeSelection,
  CodexRateLimitAccountsState
} from '../../../../shared/agent-accounts/managed-account-types'
import { claudeAccountDistroKey } from '../../../../shared/claude-account-identity'
import { resolveClaudeRuntimeSelection } from '../../../../shared/claude-runtime-selection'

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

export function getProviderAccountActiveIdForView(
  selection: ProviderAccountSelection,
  runtime: ProviderAccountRuntimeView
): string | null {
  if (runtime.runtime === 'host') {
    return selection.activeAccountIdsByRuntime?.host ?? selection.activeAccountId ?? null
  }
  if (runtime.wslDistro) {
    return selection.activeAccountIdsByRuntime?.wsl?.[runtime.wslDistro] ?? null
  }
  const wsl = selection.activeAccountIdsByRuntime?.wsl ?? {}
  if (wsl[WSL_DEFAULT_DISTRO_KEY]) {
    return wsl[WSL_DEFAULT_DISTRO_KEY]
  }
  const selectedIds = Array.from(new Set(Object.values(wsl).filter(Boolean)))
  return selectedIds.length === 1 ? selectedIds[0] : null
}

export function getClaudeAccountActiveIdForView(
  selection: ProviderAccountSelection,
  runtime: ProviderAccountRuntimeView
): string | null {
  const slots = selection.activeAccountIdsByRuntime
  if (runtime.runtime !== 'wsl' || !runtime.wslDistro?.trim() || !slots) {
    return getProviderAccountActiveIdForView(selection, runtime)
  }
  const result = resolveClaudeRuntimeSelection(slots, {
    runtime: 'wsl',
    wslDistro: runtime.wslDistro
  })
  return result.kind === 'selected' ? result.accountId : null
}

// Index aliases once per roster snapshot instead of scanning every distro for each row.
const claudeAliases = new WeakMap<Record<string, string | null>, Map<string, string | null>>()

function activeClaudeRowId(wsl: Record<string, string | null>, distro: string): string | null {
  if (Object.hasOwn(wsl, distro)) {
    return wsl[distro] ?? null
  }
  let aliases = claudeAliases.get(wsl)
  if (!aliases) {
    aliases = new Map()
    for (const [name, id] of Object.entries(wsl)) {
      const key = claudeAccountDistroKey(name)
      aliases.set(key, aliases.has(key) && aliases.get(key) !== id ? null : id)
    }
    claudeAliases.set(wsl, aliases)
  }
  return aliases.get(claudeAccountDistroKey(distro)) ?? null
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
  if (!runtime.wslDistro) {
    return true
  }
  if ('authMethod' in account && accountView.wslDistro?.trim()) {
    return (
      claudeAccountDistroKey(accountView.wslDistro) === claudeAccountDistroKey(runtime.wslDistro)
    )
  }
  return accountView.wslDistro === runtime.wslDistro
}

export function providerAccountIsActiveInView(
  account: ProviderAccount,
  selection: ProviderAccountSelection,
  runtime: ProviderAccountRuntimeView,
  options: {
    remoteOwner: boolean
  }
): boolean {
  // Remote Windows combines slots, so each row has its own target.
  const target = options.remoteOwner ? getProviderAccountRuntime(account) : runtime
  if ('authMethod' in account && target.runtime === 'wsl') {
    const wsl = selection.activeAccountIdsByRuntime?.wsl
    const distro = target.wslDistro?.trim()
    if (wsl && distro) {
      return activeClaudeRowId(wsl, distro) === account.id
    }
  }
  return getProviderAccountActiveIdForView(selection, target) === account.id
}
