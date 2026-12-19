import { randomUUID } from 'node:crypto'
import type {
  ClaudeRateLimitAccountsState,
  ClaudeSignInRequest
} from '../../../shared/agent-accounts/managed-account-types'
import { hostSystemDefaultUsageId } from '../../../shared/agent-accounts/host-system-default-usage'
import { agentModelCatalogStore } from '../../native-chat/agent-model-catalog/agent-model-catalog-store'
import { invalidateClaudeLoginRenewalChecks } from '../runtime-auth/claude-login-renewal-due'
import type { ClaudeRuntimeAuthService } from '../runtime-auth-service'
import type {
  ClaudeAccountRuntime,
  ClaudeAccountSelection,
  ClaudeAccountStore,
  ClaudeAccountUsage
} from '../selection/claude-account-selection'
import {
  getSelectedClaudeAccountIdForTarget,
  normalizeClaudeAccountSelectionTarget,
  type ClaudeAccountSelectionTarget
} from '../selection/runtime-selection'
import { claudeStateFileAsync, invalidateClaudeFolderLoginCache } from './claude-account-folder'
import type { ClaudeCommandConfig } from './claude-command-process'

export type ClaudeSystemDefaultSignInRequest = ClaudeAccountSelectionTarget & {
  systemDefault: true
}

export type ClaudeAnySignInRequest = ClaudeSignInRequest | ClaudeSystemDefaultSignInRequest

export function systemDefaultLinkRequestId(
  copyLink: boolean,
  linkRequestId?: string
): string | undefined {
  if (!copyLink) {
    return undefined
  }
  const trimmed = linkRequestId?.trim()
  return trimmed ? trimmed : randomUUID()
}

export function claudePastedCodeRequest(accountId?: string | null): ClaudeAnySignInRequest {
  return accountId === null
    ? { runtime: 'host', systemDefault: true }
    : accountId
      ? { accountId }
      : { runtime: 'host' }
}

export type ClaudeSystemDefaultLoginRuntime = ClaudeAccountRuntime &
  Partial<Pick<ClaudeRuntimeAuthService, 'prepareSystemDefaultSignIn'>> & {
    router: Pick<ClaudeRuntimeAuthService['router'], 'userHome'> &
      Partial<Pick<ClaudeRuntimeAuthService['router'], 'userConfigDirAsSet' | 'waitForShellEnv'>>
  }

async function resolveSystemDefaultSignInConfig(
  runtimeAuth: ClaudeSystemDefaultLoginRuntime,
  target: ClaudeAccountSelectionTarget
): Promise<ClaudeCommandConfig> {
  if (runtimeAuth.prepareSystemDefaultSignIn) {
    return runtimeAuth.prepareSystemDefaultSignIn(target)
  }
  if (target.runtime === 'wsl') {
    throw new Error('WSL System default sign-in is unavailable on this host.')
  }
  await runtimeAuth.router.waitForShellEnv?.()
  return {
    windowsPath: runtimeAuth.router.systemDefaultHome(),
    linuxPath: null,
    wslDistro: null,
    envConfigDir: runtimeAuth.router.userConfigDirAsSet?.() ?? null
  }
}

/** Re-authenticates the active host or WSL System default login, then clears stale auth and usage state. */
export async function runClaudeSystemDefaultSignIn(
  deps: {
    store: ClaudeAccountStore
    runtimeAuth: ClaudeSystemDefaultLoginRuntime
    rateLimits: ClaudeAccountUsage
    selection: ClaudeAccountSelection
  },
  target: ClaudeAccountSelectionTarget,
  login: (folder: ClaudeCommandConfig) => Promise<void>
): Promise<ClaudeRateLimitAccountsState> {
  const normalized = normalizeClaudeAccountSelectionTarget(target)
  if (normalized.runtime === 'wsl' && !normalized.wslDistro) {
    throw new Error('Choose a WSL distro before signing in.')
  }
  const effectiveTarget: ClaudeAccountSelectionTarget =
    normalized.runtime === 'wsl'
      ? { runtime: 'wsl', wslDistro: normalized.wslDistro }
      : { runtime: 'host' }
  if (getSelectedClaudeAccountIdForTarget(deps.store.getSettings(), effectiveTarget) !== null) {
    throw new Error('Select System default before signing in to it.')
  }
  const folder = await resolveSystemDefaultSignInConfig(deps.runtimeAuth, effectiveTarget)
  await login(folder)
  invalidateClaudeLoginRenewalChecks()
  if (effectiveTarget.runtime === 'host') {
    const stateFile = await claudeStateFileAsync(
      deps.runtimeAuth.router.userConfigDir(),
      deps.runtimeAuth.router.userHome
    )
    invalidateClaudeFolderLoginCache(stateFile)
    agentModelCatalogStore.clearAgentUnavailable('claude', 'notSignedIn', 'system')
  }
  const systemUsageId = hostSystemDefaultUsageId('claude', effectiveTarget)
  if (systemUsageId) {
    deps.rateLimits.evictInactiveClaudeCache(systemUsageId)
  }
  await deps.runtimeAuth.syncForCurrentSelection(effectiveTarget, { throwOnWslError: true })
  deps.selection.refreshUsage(undefined, effectiveTarget)
  return deps.selection.list()
}
