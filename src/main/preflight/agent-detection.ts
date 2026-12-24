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
import {
  isGhAuthenticated,
  isGlabAuthenticated,
  probeGhAuthentication
} from './hosted-cli-auth-probe'

export type { PreflightRuntimeContext }
import { refreshAgentCommandSearchPath } from '../command-path/agent-detection-shell-path'
import { isCliSelectionStale } from '../command-path/command-path-resolver'
import {
  findRunnableLocalCommand,
  isCommandAvailable
} from '../ipc/preflight/preflight-command-exec'
import {
  _resetHostedCliOnlyCache,
  readNativeAbsentHostedClisFromDefaultDistro,
  WSL_PREFLIGHT_CACHE_TTL_MS
} from './default-wsl-hosted-cli-preflight'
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
import { clearIdentityProbeCache } from './preflight-identity-probe'
export { detectAgentCommandsOnHost } from './agent-command-detection'
export {
  detectInstalledAgents,
  detectInstalledAgentsWithShellPathHydration
} from './installed-agent-detection'

import { rereadGitea, type LocalPreflightCache } from './local-preflight-cache'
import type { PreflightStatus, ProviderCliStatus } from './preflight-status'
export type { PreflightStatus }

export { detectRemoteWindowsTerminalCapabilities }
export type { RemoteWindowsTerminalCapabilities }

const LOCAL_UNREADY_PREFLIGHT_TTL_MS = 30_000
let cachedLocal: LocalPreflightCache | null = null
// Statuses whose native probe found no CLI at all, as opposed to one that failed to run.
const nativeAbsentClis = new WeakMap<PreflightStatus, Record<'gh' | 'glab', boolean>>()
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
  _resetHostedCliOnlyCache()
  preflightInFlight.clear()
  latestPreflightRun.clear()
  // In-flight probes must not repopulate the cleared cache.
  preflightCacheEpoch += 1
}

/** A CLI verdict and, on the local path, the exact copy that produced it. */
type CommandRuntime = {
  installed: boolean
  wslTarget?: WslPreflightTarget
  binary?: string
  absent?: boolean
}

async function detectCommandRuntime(
  command: 'git' | 'gh' | 'glab',
  context?: PreflightRuntimeContext
): Promise<CommandRuntime> {
  const wslTarget = getPreflightWslTarget(context)
  if (wslTarget) {
    return (await isCommandAvailable(command, wslTarget))
      ? { installed: true, wslTarget }
      : { installed: false }
  }
  // Pin auth to the copy that passed --version, so PATH cannot select the dead shim again.
  const probe = await findRunnableLocalCommand(command, { terminationBarrier: command !== 'git' })
  return probe.status === 'available'
    ? { installed: true, binary: probe.binary }
    : { installed: false, absent: probe.status === 'absent' }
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
  options?: InstalledAgentDetectionOptions,
  force: boolean | 'if-idle' = true
): Promise<RefreshAgentsResult> {
  const wslTarget = getPreflightWslTarget(context)
  if (wslTarget) {
    // Discard cached guest PATH before detecting a newly installed WSL CLI.
    invalidateWslGuestEnvironment(wslTarget.distro)
    clearIdentityProbeCache()
    const agents = await detectInstalledAgents(context, options)
    return {
      agents,
      addedPathSegments: [],
      shellHydrationOk: true,
      pathSource: 'sync_seed_only',
      pathFailureReason: 'none'
    }
  }

  const hydration = await hydrateShellPath({ force })
  const added = hydration.ok ? mergePathSegments(hydration.segments) : []
  if (force === true && process.platform === 'win32') {
    await refreshAgentCommandSearchPath(true, context)
  }
  // Passive revalidation keeps the cache: it must not respawn an identity probe per reopen.
  if (force === true) {
    clearIdentityProbeCache()
  }
  const agents = await detectInstalledAgents(context, options)
  return {
    agents,
    addedPathSegments: added,
    shellHydrationOk: hydration.ok,
    pathSource: hydration.ok ? 'shell_hydrate' : 'sync_seed_only',
    pathFailureReason: hydration.failureReason
  }
}

async function readProviderCliStatus(
  command: 'gh' | 'glab',
  isAuthenticated: (probe: CommandRuntime) => ReturnType<typeof probeGhAuthentication>,
  context: PreflightRuntimeContext | undefined,
  previous: ProviderCliStatus | undefined
): Promise<{ status: ProviderCliStatus; absent?: boolean }> {
  // A refreshed PATH can invalidate the selected executable for a signed-in CLI.
  if (previous?.authenticated && (process.platform === 'win32' || !isCliSelectionStale(command))) {
    return { status: previous }
  }
  const probe = await detectCommandRuntime(command, context)
  const auth = probe.installed && (await isAuthenticated(probe))
  return {
    status: {
      installed: probe.installed,
      ...(typeof auth === 'boolean' ? { authenticated: auth } : auth)
    },
    absent: probe.absent
  }
}

export async function runPreflightCheck(
  force = false,
  context?: PreflightRuntimeContext & { reuseWslHostedCli?: boolean }
): Promise<PreflightStatus> {
  const status = await readPreflightStatus(force, context)
  const nativeAbsent = nativeAbsentClis.get(status)
  if (!nativeAbsent || !isWindowsHostDefault(context)) {
    return status
  }
  // A cwd-less hosted CLI call whose host copy is missing runs in the default distro; report that copy.
  const distro = await defaultWslCliDistroAsync()
  if (!distro) {
    return status
  }
  const fullEntry = cachedByWslDistro.get(preflightCacheKey({ distro }))
  const hosted = await readNativeAbsentHostedClisFromDefaultDistro(
    status,
    nativeAbsent,
    distro,
    force && !context?.reuseWslHostedCli,
    fullEntry
  )
  return { ...status, ...hosted }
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
      return cachedLocal.result.gitea?.loginShellPending
        ? rereadGitea(cachedLocal)
        : cachedLocal.result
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
  previousLocalStatus: PreflightStatus | undefined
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
      (probe) =>
        probe.wslTarget
          ? probeGhAuthentication(probe, previousGhAuthenticated)
          : isGhAuthenticated(probe, previousGhAuthenticated),
      context,
      previousLocalStatus?.gh
    ),
    readProviderCliStatus('glab', isGlabAuthenticated, context, previousLocalStatus?.glab),
    previousLocalStatus ? previousLocalStatus.bitbucket : getBitbucketAuthStatus(),
    previousLocalStatus ? previousLocalStatus.azureDevOps : getAzureDevOpsAuthStatus(),
    previousLocalStatus && !previousLocalStatus.gitea?.loginShellPending
      ? previousLocalStatus.gitea
      : getGiteaAuthStatus()
  ])

  const status = {
    git: { installed: git.installed },
    gh: gh.status,
    glab: glab.status,
    bitbucket,
    azureDevOps,
    gitea
  }
  if (gh.absent || glab.absent) {
    nativeAbsentClis.set(status, { gh: gh.absent === true, glab: glab.absent === true })
  }
  return status
}
