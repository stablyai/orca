import { isMatchingAgentHookToken } from '#shared/agent-hook-listener/transport/agent-hook-token-check'
import { WSL_POLYTOKEN_ADMISSION_METHOD } from '#shared/agent-hook-listener/transport/wsl-hook-relay-contract'
import { isPlainRecord } from '#shared/validation/plain-record'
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
  if (signal.aborted || !token || state.mux !== mux || mux.isDisposed()) {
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
    onLaunchProfile: (profile) => {
      if (signal.aborted) {
        return
      }
      const grant = { profile, token }
      let grants = polytokenLaunches.get(pane)
      if (!grants) {
        grants = new Set()
        polytokenLaunches.set(pane, grants)
      }
      grants.add(grant)
      signal.addEventListener(
        'abort',
        () => {
          grants.delete(grant)
          if (grants.size === 0 && polytokenLaunches.get(pane) === grants) {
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
  const launches = new Map<string, Set<{ profile: string; token: string }>>()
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
    // The preflight has no payload. The event itself must match a host-prepared launch on the pane.
    if (paneKey === undefined && launchToken === undefined) {
      return true
    }
    const grants = typeof paneKey === 'string' ? launches.get(paneKey) : undefined
    if (!grants || typeof launchToken !== 'string') {
      return false
    }
    for (const launch of grants) {
      if (launch.profile === profile && isMatchingAgentHookToken(launchToken, launch.token)) {
        return true
      }
    }
    return false
  })
}

export function guardWslPolytokenIngest(
  deps: GuestInstallDeps,
  state: WslRelayDistroState,
  ingest: (envelope: Record<string, unknown>, connectionId: string) => void
) {
  return (envelope: Record<string, unknown>, connectionId: string) => {
    const payloadAgent = isPlainRecord(envelope.payload) ? envelope.payload.agentType : undefined
    if (envelope.source === 'polytoken' || payloadAgent === 'polytoken') {
      const grants =
        envelope.source === 'polytoken' && typeof envelope.paneKey === 'string'
          ? state.polytokenLaunches?.get(envelope.paneKey)
          : undefined
      const token = typeof envelope.launchToken === 'string' ? envelope.launchToken : null
      const matched =
        Boolean(grants && token) &&
        !envelope.isReplay &&
        wslPolytokenSettingsKey(deps.managedHookSettings()) !== null &&
        [...grants!].some((launch) => isMatchingAgentHookToken(token!, launch.token))
      if (!matched) {
        return
      }
    }
    ingest(envelope, connectionId)
  }
}
