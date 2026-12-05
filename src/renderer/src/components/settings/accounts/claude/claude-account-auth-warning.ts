import type {
  ProviderRateLimits,
  RateLimitRuntimeTarget
} from '../../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { ClaudeRateLimitAccountsState } from '../../../../../../shared/agent-accounts/managed-account-types'
import { resolveClaudeRuntimeSelection } from '../../../../../../shared/claude-runtime-selection'
import { hasUsageData } from '../../../../../../shared/agent-usage/display/usage-provider-windows'
import { getUsageRosterRowState } from '../../../status-bar/usage/usage-roster-row-state'
import {
  getProviderAccountActiveIdForView,
  WSL_DEFAULT_DISTRO_KEY
} from '../../../provider-accounts/provider-account-visibility'

type AccountRuntime = {
  runtime: 'host' | 'wsl'
  wslDistro?: string | null
}

export type ClaudeSystemDefaultSignInWarning = 'missing-sign-in'

function getClaudeSystemDefaultWarningActiveAccountId(args: {
  accounts: Pick<ClaudeRateLimitAccountsState, 'activeAccountId' | 'activeAccountIdsByRuntime'>
  runtime: AccountRuntime
  defaultWslDistro?: string | null
}): string | null {
  const runtimeDistro = args.runtime.wslDistro?.trim() || null
  if (args.runtime.runtime !== 'wsl' || runtimeDistro) {
    return getProviderAccountActiveIdForView(args.accounts, args.runtime)
  }

  const wslSelection = args.accounts.activeAccountIdsByRuntime?.wsl ?? {}
  const defaultLaneAccountId = wslSelection[WSL_DEFAULT_DISTRO_KEY]
  if (defaultLaneAccountId) {
    return defaultLaneAccountId
  }

  const defaultDistro = args.defaultWslDistro?.trim() || null
  if (!defaultDistro) {
    return null
  }
  const selection = {
    host: args.accounts.activeAccountIdsByRuntime?.host ?? args.accounts.activeAccountId ?? null,
    wsl: wslSelection
  }
  const resolved = resolveClaudeRuntimeSelection(selection, {
    runtime: 'wsl',
    wslDistro: defaultDistro
  })
  return resolved.kind === 'selected' ? resolved.accountId : null
}

function rateLimitTargetMatchesAccountRuntime(
  target: RateLimitRuntimeTarget,
  runtime: AccountRuntime,
  defaultWslDistro?: string | null
): boolean {
  if (target.runtime !== runtime.runtime) {
    return false
  }
  if (runtime.runtime === 'host') {
    return true
  }
  const defaultDistro = defaultWslDistro?.trim() || null
  const accountDistro = runtime.wslDistro?.trim() || defaultDistro
  const targetDistro = target.wslDistro?.trim() || defaultDistro
  return accountDistro !== null && accountDistro === targetDistro
}

/**
 * System default Claude follows the status-bar sign-in classification.
 * Callers pass null limits for a remote host: a desktop poll describes this machine, not that login.
 */
export function getClaudeSystemDefaultSignInWarning(args: {
  limits: ProviderRateLimits | null
  target: RateLimitRuntimeTarget
  runtime: AccountRuntime
  accounts: Pick<ClaudeRateLimitAccountsState, 'activeAccountId' | 'activeAccountIdsByRuntime'>
  defaultWslDistro?: string | null
}): ClaudeSystemDefaultSignInWarning | null {
  const activeAccountId = getClaudeSystemDefaultWarningActiveAccountId({
    accounts: args.accounts,
    runtime: args.runtime,
    defaultWslDistro: args.defaultWslDistro
  })
  if (activeAccountId !== null || args.limits === null) {
    return null
  }
  if (!rateLimitTargetMatchesAccountRuntime(args.target, args.runtime, args.defaultWslDistro)) {
    return null
  }
  const row = getUsageRosterRowState(args.limits, hasUsageData(args.limits))
  return row.kind === 'sign-in' ? 'missing-sign-in' : null
}
