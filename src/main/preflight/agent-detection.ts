// Runtime preflight must stay independent of ipcMain registration.
import type {
  PathSource,
  ShellHydrationFailureReason
} from '../../shared/shell/launch/shell-path-hydration-types'
import {
  hydrateShellPath,
  mergePathSegments
} from '../startup/shell-environment/hydrate-shell-path'
import { getAzureDevOpsAuthStatus } from '../azure-devops/client'
import { getBitbucketAuthStatus } from '../bitbucket/client'
import { getGiteaAuthStatus } from '../gitea/client'
import { _resetKnownHostsCache } from '../gitlab/projects/gitlab-known-host-probe'
import type { WslPreflightTarget } from '../ipc/preflight/preflight-wsl-agent-detection'
import {
  getPreflightWslTarget,
  isWindowsHostDefault,
  type PreflightRuntimeContext
} from '../ipc/preflight/preflight-runtime-target'
import { defaultWslCliDistroAsync } from '../git/command-runner/host-routing/wsl-command-resolution'
import { isGhAuthenticated, isGlabAuthenticated } from './hosted-cli-auth-probe'

export type { PreflightRuntimeContext }
import { refreshAgentCommandSearchPath } from '../ipc/command-path/agent-detection-shell-path'
import { detectCommandRuntime, readProviderCliStatus } from './provider-cli-runtime'
import {
  _resetGlabOnlyCache,
  readDefaultDistroGlab,
  WSL_PREFLIGHT_CACHE_TTL_MS
} from './default-wsl-glab-preflight'
import {
  detectRemoteWindowsTerminalCapabilities,
  type RemoteWindowsTerminalCapabilities
} from '../ipc/preflight/preflight-remote-windows-terminal-capabilities'
import { invalidateWslGuestEnvironment } from '../wsl/execution/wsl-guest-environment'
import { prunePreflightWslCache } from '../wsl/discovery/preflight-wsl-cache'
import { assertWslDistroRunningForExec } from '../wsl/discovery/wsl-background-exec-gate'
import {
  detectInstalledAgents,
  type InstalledAgentDetectionOptions
} from './installed-agent-detection'
export { detectAgentCommandsOnHost } from './agent-command-detection'
export {
  detectInstalledAgents,
  detectInstalledAgentsWithShellPathHydration
} from './installed-agent-detection'

type ProviderCliStatus = { installed: boolean; authenticated: boolean | null }

export type PreflightStatus = {
  git: { installed: boolean }
  authChecksSkipped?: true
  gh: ProviderCliStatus
  // Optional for older git/gh-only clients; GitLab consumers gate on authenticated.
  glab?: ProviderCliStatus
  bitbucket?: { configured: boolean; authenticated: boolean; account: string | null }
  azureDevOps?: {
    configured: boolean
    authenticated: boolean
    account: string | null
    baseUrl: string | null
    tokenConfigured: boolean
  }
  gitea?: {
    configured: boolean
    authenticated: boolean
    account: string | null
    baseUrl: string | null
    baseUrlFromEnv?: boolean
    tokenConfigured: boolean
  }
}

export { detectRemoteWindowsTerminalCapabilities }
export type { RemoteWindowsTerminalCapabilities }

const LOCAL_UNREADY_PREFLIGHT_TTL_MS = 30_000
let cachedLocal: { result: PreflightStatus; expiresAt: number } | null = null
// Statuses whose native probe found no glab at all, as opposed to one that failed to run.
const nativeGlabAbsent = new WeakSet<PreflightStatus>()
const MAX_WSL_PREFLIGHT_DISTRO_ENTRIES = 128
const cachedByWslDistro = new Map<string, { result: PreflightStatus; expiresAt: number }>()
const preflightInFlight = new Map<string, Promise<PreflightStatus>>()

// Per-key generations and reset epochs prevent older probes repopulating refreshed/cleared caches.
const latestPreflightRun = new Map<string, number>()
let preflightRunCounter = 0
let preflightCacheEpoch = 0

const LOCAL_PREFLIGHT_CACHE_KEY = 'local'

function preflightCacheKey(wslTarget: WslPreflightTarget | null): string {
  return wslTarget ? `wsl:${wslTarget.distro ?? ''}` : LOCAL_PREFLIGHT_CACHE_KEY
}

/** @internal - tests need a clean preflight cache between cases. */
export function _resetPreflightCache(): void {
  cachedLocal = null
  cachedByWslDistro.clear()
  _resetGlabOnlyCache()
  preflightInFlight.clear()
  latestPreflightRun.clear()
  // In-flight probes must not repopulate the cleared cache.
  preflightCacheEpoch += 1
}

export type RefreshAgentsResult = {
  agents: string[]
  addedPathSegments: string[]
  /** False means detection used existing PATH after shell failure. */
  shellHydrationOk: boolean
  /** Distinguish shell-hydrated PATH from the packaged seed for missing-agent triage. */
  pathSource: PathSource
  pathFailureReason: ShellHydrationFailureReason
}

/** Refresh login-shell PATH so newly installed CLIs appear without restarting Orca. */
export async function refreshShellPathAndDetectAgents(
  context?: PreflightRuntimeContext,
  options?: InstalledAgentDetectionOptions
): Promise<RefreshAgentsResult> {
  const wslTarget = getPreflightWslTarget(context)
  if (wslTarget) {
    // Discard cached guest PATH before detecting a newly installed WSL CLI.
    invalidateWslGuestEnvironment(wslTarget.distro)
    const agents = await detectInstalledAgents(context, options)
    return {
      agents,
      addedPathSegments: [],
      shellHydrationOk: true,
      pathSource: 'sync_seed_only',
      pathFailureReason: 'none'
    }
  }

  const hydration = await hydrateShellPath({ force: true })
  const added = hydration.ok ? mergePathSegments(hydration.segments) : []
  const agents = await detectInstalledAgents(context, options)
  return {
    agents,
    addedPathSegments: added,
    shellHydrationOk: hydration.ok,
    pathSource: hydration.ok ? 'shell_hydrate' : 'sync_seed_only',
    pathFailureReason: hydration.failureReason
  }
}

export async function runPreflightCheck(
  force = false,
  context?: PreflightRuntimeContext,
  allowOnlineAuth = true
): Promise<PreflightStatus> {
  const wsl = getPreflightWslTarget(context)
  const cached = wsl ? cachedByWslDistro.get(preflightCacheKey(wsl)) : cachedLocal
  const status = allowOnlineAuth
    ? await readPreflightStatus(force, context)
    : (cached?.result ?? (await executePreflightCheck(false, context, wsl, undefined, false)))
  if (!nativeGlabAbsent.has(status) || !isWindowsHostDefault(context)) {
    return status
  }
  // A cwd-less glab call whose host copy is missing runs in the default distro; report that copy.
  const distro = await defaultWslCliDistroAsync()
  if (!distro) {
    return status
  }
  const fullEntry = cachedByWslDistro.get(preflightCacheKey({ distro }))
  try {
    if (!allowOnlineAuth) {
      const wslContext = { wslDistro: distro }
      await assertWslDistroRunningForExec(distro)
      const glab = await readProviderCliStatus('glab', null, wslContext, fullEntry?.result.glab)
      return { ...status, glab: glab.status }
    }
    const glab = await readDefaultDistroGlab(distro, force, fullEntry, isGlabAuthenticated)
    return { ...status, glab }
  } catch {
    // A stopped distro is not booted for a background read (E9); the next read asks again.
    return status
  }
}

async function readPreflightStatus(
  force: boolean,
  context: PreflightRuntimeContext | undefined
): Promise<PreflightStatus> {
  const wslTarget = getPreflightWslTarget(context)
  const cacheKey = preflightCacheKey(wslTarget)
  prunePreflightWslCache(
    cachedByWslDistro,
    latestPreflightRun,
    Date.now(),
    MAX_WSL_PREFLIGHT_DISTRO_ENTRIES
  )

  if (!force) {
    if (wslTarget) {
      const entry = cachedByWslDistro.get(cacheKey)
      if (entry && entry.expiresAt > Date.now()) {
        return entry.result
      }
    } else if (cachedLocal && cachedLocal.expiresAt > Date.now()) {
      return cachedLocal.result
    }
    const inFlight = preflightInFlight.get(cacheKey)
    if (inFlight) {
      return inFlight
    }
  }

  const runId = ++preflightRunCounter
  const epochAtStart = preflightCacheEpoch
  latestPreflightRun.set(cacheKey, runId)

  const previousLocalStatus = !force && !wslTarget ? cachedLocal?.result : undefined
  const run = executePreflightCheck(force, context, wslTarget, previousLocalStatus)
  preflightInFlight.set(cacheKey, run)
  try {
    const result = await run
    // Superseded/reset probes may answer their caller but cannot populate the cache.
    const isCurrent =
      latestPreflightRun.get(cacheKey) === runId && epochAtStart === preflightCacheEpoch
    if (isCurrent) {
      if (wslTarget) {
        cachedByWslDistro.set(cacheKey, {
          result,
          expiresAt: Date.now() + WSL_PREFLIGHT_CACHE_TTL_MS
        })
        prunePreflightWslCache(
          cachedByWslDistro,
          latestPreflightRun,
          Date.now(),
          MAX_WSL_PREFLIGHT_DISTRO_ENTRIES
        )
      } else {
        // Installation and sign-in can change outside Orca while the host stays up.
        cachedLocal = {
          result,
          expiresAt:
            result.gh.authenticated && result.glab?.authenticated
              ? Infinity
              : Date.now() + LOCAL_UNREADY_PREFLIGHT_TTL_MS
        }
      }
    }
    return result
  } finally {
    // A newer forced probe must remain joinable after this older probe settles.
    if (preflightInFlight.get(cacheKey) === run) {
      preflightInFlight.delete(cacheKey)
    }
  }
}

async function executePreflightCheck(
  force: boolean,
  context: PreflightRuntimeContext | undefined,
  wslTarget: WslPreflightTarget | null,
  previousLocalStatus: PreflightStatus | undefined,
  allowOnlineAuth = true
): Promise<PreflightStatus> {
  if (wslTarget) {
    // Mounts and polls must not start a stopped distro (E9); window focus and retry clicks wake it.
    await assertWslDistroRunningForExec(wslTarget.distro)
  }
  // A CLI installer may have added its directory to the PATH since the last probe.
  const retryUnavailableCli =
    previousLocalStatus?.gh.installed === false || previousLocalStatus?.glab?.installed === false
  await refreshAgentCommandSearchPath(force || (retryUnavailableCli && 'if-idle'), context)

  if (force) {
    // Refresh GitLab host discovery too, or self-hosted login stays invisible until relaunch.
    _resetKnownHostsCache()
  }

  const previousGhAuthenticated = wslTarget
    ? cachedByWslDistro.get(preflightCacheKey(wslTarget))?.result.gh.authenticated
    : cachedLocal?.result.gh.authenticated

  // Preserve unrelated integration results on an automatic retry.
  const [git, gh, glab, bitbucket, azureDevOps, gitea] = await Promise.all([
    previousLocalStatus?.git ?? detectCommandRuntime('git', context),
    readProviderCliStatus(
      'gh',
      allowOnlineAuth
        ? (probe) => isGhAuthenticated(probe, previousGhAuthenticated ?? undefined)
        : null,
      context,
      previousLocalStatus?.gh
    ),
    readProviderCliStatus(
      'glab',
      allowOnlineAuth ? isGlabAuthenticated : null,
      context,
      previousLocalStatus?.glab
    ),
    allowOnlineAuth && !previousLocalStatus
      ? getBitbucketAuthStatus()
      : previousLocalStatus?.bitbucket,
    allowOnlineAuth && !previousLocalStatus
      ? getAzureDevOpsAuthStatus()
      : previousLocalStatus?.azureDevOps,
    allowOnlineAuth && !previousLocalStatus ? getGiteaAuthStatus() : previousLocalStatus?.gitea
  ])

  const status: PreflightStatus = {
    ...(!allowOnlineAuth ? { authChecksSkipped: true } : {}),
    git: { installed: git.installed },
    gh: gh.status,
    glab: glab.status,
    bitbucket,
    azureDevOps,
    gitea
  }
  if (glab.absent) {
    nativeGlabAbsent.add(status)
  }
  return status
}
