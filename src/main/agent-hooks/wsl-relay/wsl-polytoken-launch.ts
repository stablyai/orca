import { isMatchingAgentHookToken } from '#shared/agent-hook-listener/transport/agent-hook-token-check'
import { WSL_POLYTOKEN_ADMISSION_METHOD } from '#shared/agent-hook-listener/transport/wsl-hook-relay-contract'
import type { SshChannelMultiplexer } from '../../ssh/protocol/ssh-channel-multiplexer'
import { installWslGuestHooks } from './wsl-hook-fs-adapter'
import { wslPolytokenSettingsKey } from './wsl-polytoken-install-guard'
import type { GuestInstallDeps } from './wsl-hook-relay-guest-install'
import type { WslRelayDistroState } from './wsl-hook-relay-state'

export type WslPolytokenLaunch = {
  signal: AbortSignal
  command?: string
  env?: Record<string, string>
  onEnrolled?: () => void
}

export async function prepareRunningWslPolytokenLaunch(
  deps: GuestInstallDeps,
  state: WslRelayDistroState | undefined,
  launchKind?: 'pi' | 'omp' | WslPolytokenLaunch
): Promise<void> {
  if (typeof launchKind === 'object' && state?.phase === 'running') {
    await prepareWslPolytokenLaunch(deps, state, launchKind)
  }
}

export async function prepareWslPolytokenLaunch(
  deps: GuestInstallDeps,
  state: WslRelayDistroState,
  { command, env, signal, onEnrolled }: WslPolytokenLaunch
): Promise<void> {
  const { mux, guestHome, polytokenProfiles, polytokenLaunches } = state
  const pane = env?.ORCA_PANE_KEY
  const token = env?.ORCA_AGENT_LAUNCH_TOKEN
  if (!mux || !guestHome || !polytokenProfiles || !polytokenLaunches || !pane) {
    return
  }
  // Serialize with setup so two launches cannot race to create the same missing file.
  while (state.installation) {
    await state.installation
  }
  if (signal.aborted || state.mux !== mux || mux.isDisposed()) {
    return
  }
  polytokenLaunches.delete(pane)
  if (!token) {
    return
  }
  const getSettings = () => {
    const live = deps.managedHookSettings()
    return live && !signal.aborted && state.mux === mux && !mux.isDisposed()
      ? {
          ...live,
          agentCmdOverrides: { polytoken: command },
          agentDefaultEnv: { polytoken: env }
        }
      : null
  }
  const settings = getSettings()
  if (wslPolytokenSettingsKey(settings) === null) {
    return
  }
  const installation = installWslGuestHooks({
    mux,
    guestHome,
    distro: state.distro,
    codexHomePath: null,
    installHooks: deps.installHooks,
    installCodex: deps.installCodex,
    warn: deps.warn,
    settings,
    getSettings,
    polytokenProfiles,
    onPolytokenCancelled: () => polytokenLaunches.delete(pane),
    onLaunchProfile: (profile) => {
      const grant = { profile, token }
      polytokenLaunches.set(pane, grant)
      signal.addEventListener(
        'abort',
        () => {
          if (polytokenLaunches.get(pane) === grant) {
            polytokenLaunches.delete(pane)
          }
        },
        { once: true }
      )
      onEnrolled?.()
    }
  })
  state.installation = installation
  try {
    await installation
  } finally {
    if (state.installation === installation) {
      state.installation = undefined
    }
  }
}

export function bindWslPolytokenAdmission(
  deps: GuestInstallDeps,
  state: WslRelayDistroState,
  mux: SshChannelMultiplexer,
  supported: boolean
): void {
  // Grants belong to this relay, not to a durable script or an unacknowledged rename.
  const profiles = supported ? new Set<string>() : undefined
  state.polytokenProfiles = profiles
  const launches = new Map<string, { profile: string; token: string }>()
  state.polytokenLaunches = launches
  mux.onRequest(WSL_POLYTOKEN_ADMISSION_METHOD, ({ profile, paneKey, launchToken }) => {
    if (
      state.mux !== mux ||
      mux.isDisposed() ||
      typeof profile !== 'string' ||
      !profiles?.has(profile) ||
      wslPolytokenSettingsKey(deps.managedHookSettings()) === null
    ) {
      return false
    }
    // The preflight has no payload. The event itself must match the host-prepared pane.
    if (paneKey === undefined && launchToken === undefined) {
      return true
    }
    const launch = typeof paneKey === 'string' && launches.get(paneKey)
    return Boolean(
      launch &&
      launch.profile === profile &&
      typeof launchToken === 'string' &&
      isMatchingAgentHookToken(launchToken, launch.token)
    )
  })
}

export function guardWslPolytokenIngest(
  deps: GuestInstallDeps,
  state: WslRelayDistroState,
  ingest: (envelope: Record<string, unknown>, connectionId: string) => void
) {
  return (envelope: Record<string, unknown>, connectionId: string) => {
    if (envelope.source === 'polytoken') {
      const launch =
        typeof envelope.paneKey === 'string' && state.polytokenLaunches?.get(envelope.paneKey)
      if (
        !launch ||
        envelope.isReplay ||
        typeof envelope.launchToken !== 'string' ||
        !isMatchingAgentHookToken(envelope.launchToken, launch.token) ||
        wslPolytokenSettingsKey(deps.managedHookSettings()) === null
      ) {
        return
      }
    }
    ingest(envelope, connectionId)
  }
}
