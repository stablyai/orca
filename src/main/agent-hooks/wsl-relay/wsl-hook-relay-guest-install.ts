import {
  WSL_HOOK_FS_METHODS,
  wslHookRelayEndpointFilePath
} from '../../../shared/agent-hook-listener/transport/wsl-hook-relay-contract'
import type { WslRelayDistroState } from './wsl-hook-relay-state'
import type { ManagedHookDetectionSettings } from '../installation/managed-hook-detection-commands'
import type { installRemoteManagedAgentHooks } from '../installation/remote-managed-hook-installers'
import { requestGuestOpenCodeOverlayDir } from './wsl-guest-plugin-install'
import { installWslGuestHooks } from './wsl-hook-fs-adapter'
import type { WslHookRelayManagerDeps } from './wsl-hook-relay-deps'
import { wslHookRelayStateKey } from './wsl-hook-relay-state-key'
import type { SshChannelMultiplexer } from '../../ssh/protocol/ssh-channel-multiplexer'
import { isAgentStatusHooksEnabledForAgent } from '#shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { isManagedAgentHookTarget } from '#shared/agent-hook-listener/configuration/managed-agent-hook-targets'
import type { PluginSources } from '../../../wsl-guest/plugins/installation/plugin-sources'
import type { WslHookInstallProps } from '../../../shared/telemetry/schemas/telemetry-wsl-hook-install-schema'

type GuestInstallDeps = {
  installHooks: typeof installRemoteManagedAgentHooks
  installCodex: WslHookRelayManagerDeps['installCodex']
  managedHookSettings: () => ManagedHookDetectionSettings
  pluginSources: () => PluginSources
  warn: (message: string) => void
}

async function installPending(
  deps: GuestInstallDeps,
  state: WslRelayDistroState,
  mux: SshChannelMultiplexer,
  guestHome: string,
  onOutcome?: (outcome: WslHookInstallProps) => void
): Promise<void> {
  // A relay can outlive many panes. Consume each request once, never on reconnect.
  for (const [agent, home] of state.pendingInstalls) {
    state.pendingInstalls.delete(agent)
    if (state.mux !== mux || mux.isDisposed()) {
      return
    }
    const settings = deps.managedHookSettings()
    if (!isAgentStatusHooksEnabledForAgent(settings, agent)) {
      continue
    }
    if (isManagedAgentHookTarget(agent)) {
      await installWslGuestHooks({
        mux,
        guestHome,
        codexHomePath: home ?? null,
        distro: state.distro,
        installHooks: deps.installHooks,
        installCodex: deps.installCodex,
        settings,
        warn: deps.warn,
        onOutcome,
        requestedAgent: agent,
        stillEnabled: () =>
          state.mux === mux && isAgentStatusHooksEnabledForAgent(deps.managedHookSettings(), agent)
      })
    }
    if (
      !['opencode', 'opencode2', 'claude', 'pi', 'omp'].includes(agent) ||
      state.mux !== mux ||
      !isAgentStatusHooksEnabledForAgent(deps.managedHookSettings(), agent)
    ) {
      continue
    }
    const overlay = await requestGuestOpenCodeOverlayDir(mux, deps, state.distro, agent)
    if (state.mux !== mux || overlay.kind !== 'dir') {
      continue
    }
    if (agent === 'claude') {
      state.claudeAgentViewDir = overlay.claudeDir
      state.claudeConfigDir = overlay.claudeConfig
    }
    if (agent === 'opencode') {
      state.opencodeOverlayDir = overlay.dir
    }
    if (agent === 'opencode2') {
      state.opencode2OverlayDir = overlay.dir2
    }
    if (agent === 'pi') {
      state.piAgentDir = overlay.piDir
    }
    if (agent === 'omp') {
      state.ompStatusExtension = overlay.ompDir
    }
  }
}

export async function maybeRerunWslRelayGuestInstall(
  deps: GuestInstallDeps,
  state: WslRelayDistroState,
  onOutcome?: (outcome: WslHookInstallProps) => void
): Promise<void> {
  while (state.installation) {
    await state.installation
  }
  const { mux, guestHome } = state
  if (!mux || !guestHome || !state.pendingInstalls.size) {
    return
  }
  state.installation = Promise.resolve().then(() =>
    installPending(deps, state, mux, guestHome, onOutcome)
  )
  try {
    await state.installation
  } finally {
    state.installation = undefined
  }
}

export async function installWslRelayGuestFromHome(
  deps: GuestInstallDeps,
  state: WslRelayDistroState,
  mux: SshChannelMultiplexer,
  instanceKey: string,
  onOutcome?: (outcome: WslHookInstallProps) => void
): Promise<void> {
  const homeResult = (await mux.request(WSL_HOOK_FS_METHODS.home)) as {
    ok?: boolean
    home?: string
    portFallback?: boolean
    boundPort?: number
  }
  if (homeResult?.ok !== true || typeof homeResult.home !== 'string') {
    throw new Error(`relay for '${state.distro}' returned no home dir`)
  }
  if (homeResult.portFallback === true) {
    deps.warn(
      `[agent-hooks] WSL hook relay (${state.distro}): preferred port occupied in guest; bound ${homeResult.boundPort ?? 'unknown'} (endpoint-file re-coordination)`
    )
  }
  state.guestHome = homeResult.home
  state.guestEndpointFilePath = wslHookRelayEndpointFilePath(homeResult.home, instanceKey)
  await maybeRerunWslRelayGuestInstall(deps, state, onOutcome)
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
