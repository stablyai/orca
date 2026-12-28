import { createHash } from 'node:crypto'
import { posix } from 'node:path'
import { BoundedMap } from '#shared/collections/bounded-map'
import { isPlainRecord } from '#shared/validation/plain-record'
import { dedupeInFlightRun } from '#shared/concurrency/in-flight-run-dedupe'
import {
  WSL_HOOK_FS_METHODS,
  wslHookRelayEndpointFilePath
} from '../../../shared/agent-hook-listener/transport/wsl-hook-relay-contract'
import {
  isCurrentWslHookLaunch,
  type WslHookLaunch,
  type WslRelayDistroState
} from './wsl-hook-relay-state'
import type { ManagedHookDetectionSettings } from '../installation/managed-hook-detection-commands'
import type { installRemoteManagedAgentHooks } from '../installation/remote-managed-hook-installers'
import { requestGuestOpenCodeOverlayDir } from './wsl-guest-plugin-install'
import { installWslGuestHooks } from './wsl-hook-fs-adapter'
import { getClaudeWslProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { resolvePinnedWslCodexHome } from '../../codex/configuration/homes/managed-wsl-codex-home-registry'
import type { WslHookRelayManagerDeps } from './wsl-hook-relay-deps'
import { wslHookRelayStateKey } from './wsl-hook-relay-state-key'
import type { SshChannelMultiplexer } from '../../ssh/protocol/ssh-channel-multiplexer'
import { isAgentStatusHooksEnabledForAgent } from '#shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { isAgentHookTarget } from '#shared/agent-hook-listener/configuration/agent-hook-types'
import type { WslHookInstallProps } from '../../../shared/telemetry/schemas/telemetry-wsl-hook-install-schema'

type GuestInstallDeps = {
  installHooks: typeof installRemoteManagedAgentHooks
  installCodex: WslHookRelayManagerDeps['installCodex']
  managedHookSettings: () => ManagedHookDetectionSettings
  pluginSources: WslHookRelayManagerDeps['pluginSources']
  warn: (message: string) => void
}

function launchCodexHome(
  launch: WslHookLaunch,
  state: WslRelayDistroState,
  settings: ManagedHookDetectionSettings
) {
  return launch.codexHomePin === undefined
    ? launch.codexHomePath
    : resolvePinnedWslCodexHome(
        launch.codexHomePin,
        state.distro,
        state.guestHome,
        settings?.codexManagedAccounts
      )
}

export function installWslHooksForLaunch(
  deps: GuestInstallDeps,
  state: WslRelayDistroState,
  launch: WslHookLaunch,
  onOutcome?: (outcome: WslHookInstallProps) => void
): Promise<void> {
  const { agent } = launch
  const settings = deps.managedHookSettings()
  const codexHomePath = agent === 'codex' ? launchCodexHome(launch, state, settings) : undefined
  // The relay retries a skipped or failed WSL home preparation, never a successful one.
  if (agent === 'codex' && (launch.codexHooksPrepared || !codexHomePath)) {
    return Promise.resolve()
  }
  if (!isCurrentWslHookLaunch(launch) || !isAgentStatusHooksEnabledForAgent(settings, agent)) {
    state.recentInstalls?.delete(agent)
    return Promise.resolve()
  }
  const keyFor = (current: ManagedHookDetectionSettings) =>
    JSON.stringify([
      agent,
      launch.revision,
      codexHomePath,
      agent === 'claude' ? launch.claudeProfileHome : null,
      agent === 'hermes' ? launch.hermesProfile : null,
      current?.agentCmdOverrides?.[agent],
      current?.disabledTuiAgents,
      agent === 'claude' && current?.claudeSubagentNavigationEnabled
    ])
  const key = keyFor(settings)
  const until = state.recentInstalls?.get(agent)?.get(key)
  if (until && until > Date.now()) {
    return Promise.resolve()
  }
  // Share equal requests, but serialize distinct writers to the same guest.
  return dedupeInFlightRun((state.pendingInstalls ??= new Map()), key, () => {
    if (agent !== 'codex') {
      state.recentInstalls?.delete(agent)
    }
    const previous = state.installation ?? Promise.resolve()
    const task = previous.then(async () => {
      // A preference can change while queued or between detection and plugin publication.
      let unchanged = true
      const managedHookSettings = () => {
        const current = deps.managedHookSettings()
        unchanged &&= keyFor(current) === key
        return current
      }
      const installed = await installGuestAgent(
        { ...deps, managedHookSettings },
        state,
        launch.codexHomePin === undefined ? launch : { ...launch, codexHomePath },
        onOutcome
      )
      // Hermes can change its active profile or delete it between launches.
      if (installed && unchanged && agent !== 'hermes') {
        // A distro may alternate between several managed Codex homes.
        const installs = (state.recentInstalls ??= new Map())
        const recent =
          installs.get(agent) ??
          new BoundedMap<string, number>({
            maxEntries: agent === 'codex' ? 8 : 1
          })
        recent.set(key, Date.now() + 30_000)
        installs.set(agent, recent)
      } else {
        state.recentInstalls?.delete(agent)
      }
    })
    state.installation = task.catch(() => {})
    return task
  })
}

async function installGuestAgent(
  deps: GuestInstallDeps,
  state: WslRelayDistroState,
  launch: WslHookLaunch,
  onOutcome?: (outcome: WslHookInstallProps) => void
): Promise<boolean> {
  const { mux, guestHome } = state
  const { agent, codexHomePath, claudeProfileHome, hermesProfile } = launch
  if (!mux || !guestHome || mux.isDisposed()) {
    return false
  }
  const shouldContinue = () => {
    if (state.mux !== mux || mux.isDisposed() || !isCurrentWslHookLaunch(launch)) {
      return false
    }
    const settings = deps.managedHookSettings()
    return (
      isAgentStatusHooksEnabledForAgent(settings, agent) &&
      (launch.codexHomePin === undefined ||
        launchCodexHome(launch, state, settings) === codexHomePath)
    )
  }
  if (!shouldContinue()) {
    return false
  }
  let installed = true
  if (isAgentHookTarget(agent)) {
    installed = await installWslGuestHooks({
      mux,
      guestHome,
      agent,
      hermesProfile,
      codexHomePath: codexHomePath ?? null,
      distro: state.distro,
      installHooks: deps.installHooks,
      installCodex: deps.installCodex,
      settings: deps.managedHookSettings(),
      shouldContinue,
      warn: deps.warn,
      onOutcome
    })
  }
  if (!shouldContinue()) {
    return false
  }
  if (!['claude', 'opencode', 'opencode2', 'pi', 'omp'].includes(agent)) {
    return installed
  }
  if (agent === 'claude' && installed && claudeProfileHome) {
    const router = getClaudeWslProfileRouter()
    if (router) {
      try {
        installed = await router.prepareTerminalHooks(
          state.distro,
          guestHome,
          claudeProfileHome,
          shouldContinue
        )
      } catch (error) {
        deps.warn(
          `[agent-hooks] could not refresh Claude profile in '${state.distro}': ${String(error)}`
        )
        installed = false
      }
    }
  }
  if (!shouldContinue()) {
    return false
  }
  const overlay = await requestGuestOpenCodeOverlayDir(mux, deps, state.distro, agent)
  if (!shouldContinue() || overlay.kind === 'unavailable') {
    return false
  }
  const dirs = overlay.kind === 'dir' ? overlay : undefined
  if (agent === 'claude') {
    state.claudeAgentViewDir = dirs?.claudeDir
    state.claudeConfigDir = dirs?.claudeConfig
  } else if (agent === 'opencode') {
    state.opencodeOverlayDir = dirs?.dir
  } else if (agent === 'opencode2') {
    state.opencode2OverlayDir = dirs?.dir2
  } else if (agent === 'pi') {
    state.piAgentDir = dirs?.piDir
  } else if (agent === 'omp') {
    state.ompStatusExtension = dirs?.ompDir
  }
  // Claude's optional view can be absent under corporate policy even when status is ready.
  return installed && (overlay.kind === 'dir' || agent === 'claude')
}

export async function installWslRelayGuestFromHome(
  deps: GuestInstallDeps,
  state: WslRelayDistroState,
  mux: SshChannelMultiplexer,
  instanceKey: string
): Promise<void> {
  const homeResult = await mux.request(WSL_HOOK_FS_METHODS.home)
  if (!isPlainRecord(homeResult) || homeResult.ok !== true || typeof homeResult.home !== 'string') {
    throw new Error(`relay for '${state.distro}' returned no home dir`)
  }
  if (homeResult.portFallback === true) {
    const port = typeof homeResult.boundPort === 'number' ? homeResult.boundPort : 'unknown'
    deps.warn(
      `[agent-hooks] WSL hook relay (${state.distro}): preferred port occupied in guest; bound ${port} (endpoint-file re-coordination)`
    )
  }
  state.guestHome = homeResult.home
  state.guestEndpointFilePath = wslHookRelayEndpointFilePath(homeResult.home, instanceKey)
  // A restarted guest reports fingerprints only. Reuse the known locations without sending an install request.
  state.ompStatusExtension = undefined
  state.opencodeOverlayDir = undefined
  state.opencode2OverlayDir = undefined
  const installed = homeResult.installedPlugins
  if (isPlainRecord(installed)) {
    const digest = (source: string) => createHash('sha256').update(source).digest('hex')
    for (const agent of ['omp', 'opencode', 'opencode2'] as const) {
      if (
        !installed[agent] ||
        !isAgentStatusHooksEnabledForAgent(deps.managedHookSettings(), agent)
      ) {
        continue
      }
      const sources = deps.pluginSources(agent)
      const source =
        agent === 'omp'
          ? sources.ompExtensionSource
          : agent === 'opencode'
            ? sources.opencodePluginSource
            : sources.opencode2PluginSource
      if (!source || installed[agent] !== digest(source)) {
        continue
      }
      if (agent === 'omp') {
        state.ompStatusExtension = posix.join(
          homeResult.home,
          '.omp/agent/extensions/orca-agent-status.ts'
        )
      } else {
        const dir = posix.join(
          homeResult.home,
          '.orca-relay',
          `${agent}-overlays`,
          digest(instanceKey).slice(0, 32)
        )
        if (agent === 'opencode') {
          state.opencodeOverlayDir = dir
        } else {
          state.opencode2OverlayDir = dir
        }
      }
    }
  }
}

export function reportWslHookInstallOnce(
  reported: Set<string>,
  distro: string,
  outcome: WslHookInstallProps | WslHookInstallProps['reason'] | undefined,
  report?: (outcome: WslHookInstallProps) => void
): void {
  const key = wslHookRelayStateKey(distro)
  if (!key || !outcome || reported.has(key)) {
    return
  }
  reported.add(key)
  const payload =
    typeof outcome === 'string'
      ? ({ result: 'failed', reason: outcome, installed_count: 0, failed_count: 0 } as const)
      : outcome
  try {
    report?.(payload)
  } catch {}
}
