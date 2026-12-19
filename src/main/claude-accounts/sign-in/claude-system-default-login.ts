import type {
  ClaudeRateLimitAccountsState,
  ClaudeSignInRequest
} from '../../../shared/agent-accounts/managed-account-types'
import { hostSystemDefaultUsageId } from '../../../shared/agent-accounts/host-system-default-usage'
import { agentModelCatalogStore } from '../../native-chat/agent-model-catalog/agent-model-catalog-store'
import { captureLoginShellEnvironment } from '../../startup/shell-environment/login-shell-environment'
import { resolveProfileLoadingShell } from '../../startup/shell-environment/hydrate-shell-path'
import { invalidateClaudeLoginRenewalChecks } from '../runtime-auth/claude-login-renewal-due'
import type { ClaudeRuntimeAuthService } from '../runtime-auth-service'
import type {
  ClaudeAccountRuntime,
  ClaudeAccountSelection,
  ClaudeAccountSettings,
  ClaudeAccountStore,
  ClaudeAccountUsage
} from '../selection/claude-account-selection'
import { getSelectedClaudeAccountIdForTarget } from '../selection/runtime-selection'
import { claudeStateFileAsync, invalidateClaudeFolderLoginCache } from './claude-account-folder'
import type { ClaudeCommandConfig } from './claude-command-process'

export type ClaudeSystemDefaultSignInRequest = {
  runtime: 'host'
  systemDefault: true
}

export type ClaudeAnySignInRequest = ClaudeSignInRequest | ClaudeSystemDefaultSignInRequest

export const CLAUDE_WSL_SYSTEM_DEFAULT_UNSUPPORTED_MESSAGE =
  'WSL System default sign-in is not supported from Settings. Select System default and run `claude auth login` in a WSL terminal.'

/** Reject explicit non-host targets so a WSL request can never fall through to host credentials. */
export function assertHostSystemDefaultTarget(target?: unknown): void {
  if (target === undefined || target === null) {
    return
  }
  if (typeof target !== 'object') {
    throw new Error(CLAUDE_WSL_SYSTEM_DEFAULT_UNSUPPORTED_MESSAGE)
  }
  const runtime: unknown = Reflect.get(target, 'runtime')
  const wslDistro: unknown = Reflect.get(target, 'wslDistro')
  const hasWslDistro =
    typeof wslDistro === 'string'
      ? Boolean(wslDistro.trim())
      : wslDistro !== undefined && wslDistro !== null
  if ((runtime !== undefined && runtime !== 'host') || hasWslDistro) {
    throw new Error(CLAUDE_WSL_SYSTEM_DEFAULT_UNSUPPORTED_MESSAGE)
  }
}

export function assertHostSystemDefaultSelected(settings: ClaudeAccountSettings): void {
  if (getSelectedClaudeAccountIdForTarget(settings, { runtime: 'host' }) !== null) {
    throw new Error('Select System default before signing in to it.')
  }
}

export function assertClaudeSignInAllowed(
  request: ClaudeAnySignInRequest,
  settings: ClaudeAccountSettings
): void {
  if ('systemDefault' in request) {
    assertHostSystemDefaultSelected(settings)
  }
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
      Partial<Pick<ClaudeRuntimeAuthService['router'], 'userConfigDirAsSet' | 'refreshShellEnv'>>
  }

/** Re-capture the host login shell environment so recent CLAUDE_CONFIG_DIR edits are honored. */
export async function captureFreshClaudeShellEnv(): Promise<NodeJS.ProcessEnv> {
  const capture = await captureLoginShellEnvironment({ startedAfter: Date.now() })
  if (resolveProfileLoadingShell() && capture.status !== 'captured') {
    throw new Error('Could not read the shell environment for System default sign-in.')
  }
  return capture.env
}

async function resolveHostSystemDefaultSignInConfig(
  runtimeAuth: ClaudeSystemDefaultLoginRuntime
): Promise<ClaudeCommandConfig> {
  if (runtimeAuth.prepareSystemDefaultSignIn) {
    return runtimeAuth.prepareSystemDefaultSignIn()
  }
  await runtimeAuth.router.refreshShellEnv?.(captureFreshClaudeShellEnv)
  return {
    windowsPath: runtimeAuth.router.systemDefaultHome(),
    linuxPath: null,
    wslDistro: null,
    envConfigDir: runtimeAuth.router.userConfigDirAsSet?.() ?? null
  }
}

/** Re-authenticates the active host System default login, then clears stale auth and usage state. */
export async function runClaudeSystemDefaultSignIn(
  deps: {
    store: ClaudeAccountStore
    runtimeAuth: ClaudeSystemDefaultLoginRuntime
    rateLimits: ClaudeAccountUsage
    selection: ClaudeAccountSelection
  },
  login: (folder: ClaudeCommandConfig) => Promise<void>
): Promise<ClaudeRateLimitAccountsState> {
  const hostTarget = { runtime: 'host' } as const
  assertHostSystemDefaultSelected(deps.store.getSettings())
  const folder = await resolveHostSystemDefaultSignInConfig(deps.runtimeAuth)
  await login(folder)
  invalidateClaudeLoginRenewalChecks()
  const stateFile = await claudeStateFileAsync(
    deps.runtimeAuth.router.userConfigDir(),
    deps.runtimeAuth.router.userHome
  )
  invalidateClaudeFolderLoginCache(stateFile)
  agentModelCatalogStore.clearAgentUnavailable('claude', 'notSignedIn', 'system')
  const systemUsageId = hostSystemDefaultUsageId('claude', hostTarget)
  if (systemUsageId) {
    deps.rateLimits.evictInactiveClaudeCache(systemUsageId)
  }
  await deps.runtimeAuth.syncForCurrentSelection(hostTarget).catch((error: unknown) => {
    console.warn(
      '[claude-accounts] Signed in to System default, but could not refresh host routing:',
      error
    )
  })
  deps.selection.refreshUsage(undefined, hostTarget)
  return deps.selection.list()
}
