import type { CodexRateLimitAccountsState } from '../../../../../shared/agent-accounts/managed-account-types'
import {
  getCodexStatusWslKey,
  type CodexStatusRuntimeTarget
} from '../accounts/status-bar-runtime-targets'

type CodexStatusAccount = CodexRateLimitAccountsState['accounts'][number]

function getSingleConcreteCodexWslDistro(state: CodexRateLimitAccountsState): string | null {
  const keys = new Map<string, string>()
  for (const [key, accountId] of Object.entries(state.activeAccountIdsByRuntime?.wsl ?? {})) {
    if (accountId && key !== '__default__') {
      keys.set(key.toLowerCase(), key)
    }
  }
  for (const account of state.accounts) {
    const key = getCodexStatusWslKey(account.wslDistro)
    if (account.managedHomeRuntime === 'wsl' && key !== '__default__') {
      keys.set(key.toLowerCase(), key)
    }
  }
  return keys.size === 1 ? Array.from(keys.values())[0] : null
}

export function normalizeCodexStatusRuntimeTarget(
  state: CodexRateLimitAccountsState,
  target: CodexStatusRuntimeTarget
): CodexStatusRuntimeTarget {
  if (target.runtime !== 'wsl' || target.wslDistro) {
    return target
  }
  const concreteDistro = getSingleConcreteCodexWslDistro(state)
  return concreteDistro ? { runtime: 'wsl', wslDistro: concreteDistro } : target
}

export function getCodexStatusActiveId(
  state: Pick<CodexRateLimitAccountsState, 'activeAccountId' | 'activeAccountIdsByRuntime'>,
  target: CodexStatusRuntimeTarget
): string | null {
  const selection = state.activeAccountIdsByRuntime
  if (target.runtime === 'host') {
    return selection?.host ?? state.activeAccountId ?? null
  }
  const distroKey = getCodexStatusWslKey(target.wslDistro).toLowerCase()
  const matching = Object.entries(selection?.wsl ?? {}).filter(
    ([key]) => key.toLowerCase() === distroKey
  )
  const matchingIds = new Set(matching.map(([, id]) => id))
  const distroSelection = matchingIds.size === 1 ? matching[0]?.[1] : null
  if (target.wslDistro || matching.length > 0) {
    return distroSelection ?? null
  }
  const selectedIds = Array.from(new Set(Object.values(selection?.wsl ?? {}).filter(Boolean)))
  return selectedIds.length === 1 ? selectedIds[0] : null
}

export function getCodexStatusAccountsForTarget(
  state: CodexRateLimitAccountsState,
  target: CodexStatusRuntimeTarget
): CodexStatusAccount[] {
  if (target.runtime === 'host') {
    return state.accounts.filter((account) => account.managedHomeRuntime !== 'wsl')
  }
  return state.accounts.filter(
    (account) =>
      account.managedHomeRuntime === 'wsl' &&
      getCodexStatusWslKey(account.wslDistro).toLowerCase() ===
        getCodexStatusWslKey(target.wslDistro).toLowerCase()
  )
}
