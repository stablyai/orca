import { isPlainRecord } from '#shared/validation/plain-record'
import {
  WSL_HOOK_FS_METHODS,
  WSL_POLYTOKEN_ADMISSION_METHOD,
  wslHookRelayEndpointFilePath
} from '../../../shared/agent-hook-listener/transport/wsl-hook-relay-contract'
import type { WslRelayDistroState } from './wsl-hook-relay-state'
import type { ManagedHookDetectionSettings } from '../installation/managed-hook-detection-commands'
import type { installRemoteManagedAgentHooks } from '../installation/remote-managed-hook-installers'
import { requestGuestOpenCodeOverlayDir } from './wsl-guest-plugin-install'
import { installWslGuestHooks, wslPolytokenSettingsKey } from './wsl-hook-fs-adapter'
import { REINSTALL_MIN_INTERVAL_MS, type WslHookRelayManagerDeps } from './wsl-hook-relay-deps'
import type { SshChannelMultiplexer } from '../../ssh/protocol/ssh-channel-multiplexer'
import { openCodePluginSettingsKey } from '../installation/opencode-plugin-settings'
import type { PluginSources } from '../../../wsl-guest/plugins/installation/plugin-sources'

type GuestInstallDeps = {
  installHooks: typeof installRemoteManagedAgentHooks
  installCodex: WslHookRelayManagerDeps['installCodex']
  managedHookSettings: () => ManagedHookDetectionSettings
  pluginSources: () => PluginSources
  warn: (message: string) => void
}

type GuestInstallState = {
  distro: string
  mux?: SshChannelMultiplexer
  guestHome?: string
  codexHomePath?: string
  claudeAgentViewDir?: string
  claudeConfigDir?: string
  opencodeOverlayDir?: string
  opencode2OverlayDir?: string
  piAgentDir?: string
  ompStatusExtension?: string
  lastInstallAt?: number
  lastOpenCodeSettings?: string
  lastPolytokenRoots?: string | null
  polytokenProfiles?: Set<string>
  // Failed attempts throttle retries without claiming the guest accepted those settings.
  lastAttemptOpenCodeSettings?: string
  lastInstallMux?: SshChannelMultiplexer
  launchKinds?: Set<'pi' | 'omp'>
  installation?: Promise<void>
}

function* requestedKinds(state: GuestInstallState): Generator<'pi' | 'omp' | undefined> {
  if (!state.launchKinds?.size) {
    yield undefined
  }
  if (state.launchKinds) {
    yield* state.launchKinds
  }
}

export async function runWslRelayGuestInstall(
  deps: GuestInstallDeps,
  state: GuestInstallState,
  mux: SshChannelMultiplexer,
  guestHome: string
): Promise<void> {
  if (state.installation) {
    return state.installation
  }
  // Publish ownership before an installer can re-enter the ensure path.
  const installation = Promise.resolve().then(() =>
    installGuestHooksAndPlugins(deps, state, mux, guestHome)
  )
  state.installation = installation
  try {
    await installation
  } finally {
    if (state.installation === installation) {
      state.installation = undefined
    }
  }
}

async function installGuestHooksAndPlugins(
  deps: GuestInstallDeps,
  state: GuestInstallState,
  mux: SshChannelMultiplexer,
  guestHome: string
): Promise<void> {
  if (state.mux !== mux || mux.isDisposed()) {
    return
  }
  if (state.lastInstallMux !== mux) {
    state.lastOpenCodeSettings = undefined
  }
  state.lastInstallMux = mux
  state.lastInstallAt = Date.now()
  const hookSettings = deps.managedHookSettings()
  state.lastPolytokenRoots = wslPolytokenSettingsKey(hookSettings)
  state.lastAttemptOpenCodeSettings = openCodePluginSettingsKey(hookSettings)
  await installWslGuestHooks({
    mux,
    guestHome,
    codexHomePath: state.codexHomePath ?? null,
    distro: state.distro,
    installHooks: deps.installHooks,
    installCodex: deps.installCodex,
    settings: hookSettings,
    getSettings: () => (state.mux === mux && !mux.isDisposed() ? deps.managedHookSettings() : null),
    polytokenProfiles: state.polytokenProfiles,
    onPolytokenCancelled: () => {
      state.lastPolytokenRoots = undefined
    },
    warn: deps.warn
  })
  // Record plugin overlays for PTY environments only while this relay still owns the state.
  const kinds = requestedKinds(state)
  for (const kind of kinds) {
    if (state.mux !== mux || mux.isDisposed()) {
      return
    }
    const currentSettings = deps.managedHookSettings()
    const settings = currentSettings && {
      ...currentSettings,
      disabledTuiAgents: currentSettings.disabledTuiAgents?.slice()
    }
    const settingsKey = openCodePluginSettingsKey(settings)
    state.lastAttemptOpenCodeSettings = settingsKey
    const overlay = await requestGuestOpenCodeOverlayDir(
      mux,
      { ...deps, managedHookSettings: () => settings },
      state.distro,
      kind
    )
    if (state.mux !== mux || mux.isDisposed()) {
      return
    }
    if (overlay.kind !== 'unavailable') {
      state.lastOpenCodeSettings = settingsKey
      state.claudeAgentViewDir = overlay.kind === 'dir' ? overlay.claudeDir : undefined
      state.claudeConfigDir = overlay.kind === 'dir' ? overlay.claudeConfig : undefined
      state.opencodeOverlayDir = overlay.kind === 'dir' ? overlay.dir : undefined
      state.opencode2OverlayDir = overlay.kind === 'dir' ? overlay.dir2 : undefined
      if (kind === 'pi') {
        state.piAgentDir = overlay.kind === 'dir' ? overlay.piDir : undefined
      } else if (kind === 'omp') {
        state.ompStatusExtension = overlay.kind === 'dir' ? overlay.ompDir : undefined
      }
    }
  }
}

export async function maybeRerunWslRelayGuestInstall(
  deps: GuestInstallDeps,
  state: GuestInstallState
): Promise<void> {
  let waited = false
  // Every settled pass can expose newer settings or another waiter's task.
  for (;;) {
    try {
      if (state.installation) {
        waited = true
        await state.installation
        continue
      }
      const mux = state.mux
      const guestHome = state.guestHome
      const settings = deps.managedHookSettings()
      const settingsKey = openCodePluginSettingsKey(settings)
      if (
        !mux ||
        !guestHome ||
        mux.isDisposed() ||
        (state.lastInstallMux === mux &&
          state.lastPolytokenRoots === wslPolytokenSettingsKey(settings) &&
          (waited || Date.now() - (state.lastInstallAt ?? 0) < REINSTALL_MIN_INTERVAL_MS) &&
          (state.lastOpenCodeSettings === settingsKey ||
            state.lastAttemptOpenCodeSettings === settingsKey))
      ) {
        return
      }
      waited = true
      await runWslRelayGuestInstall(deps, state, mux, guestHome)
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err)
      deps.warn(`[agent-hooks] WSL hook reinstall for '${state.distro}' failed: ${detail}`)
    }
  }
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
  // Grants belong to this relay, not to a durable script or an unacknowledged rename.
  const profiles = homeResult.polytokenAdmission === true ? new Set<string>() : undefined
  state.polytokenProfiles = profiles
  mux.onRequest(
    WSL_POLYTOKEN_ADMISSION_METHOD,
    ({ profile }) =>
      state.mux === mux &&
      !mux.isDisposed() &&
      typeof profile === 'string' &&
      profiles?.has(profile) === true &&
      wslPolytokenSettingsKey(deps.managedHookSettings()) !== null
  )
  state.guestHome = homeResult.home
  state.guestEndpointFilePath = wslHookRelayEndpointFilePath(homeResult.home, instanceKey)
  await runWslRelayGuestInstall(deps, state, mux, homeResult.home)
}
