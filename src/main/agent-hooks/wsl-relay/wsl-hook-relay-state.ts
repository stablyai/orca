import { BoundedMap } from '#shared/collections/bounded-map'
import { wslHookLaunchRevision } from '../installation/agent-hook-launch-state'
import type { AgentHookWriteTarget } from '#shared/agent-hook-listener/configuration/agent-hook-consent'
import type { SshChannelMultiplexer } from '../../ssh/protocol/ssh-channel-multiplexer'

export type WslHookLaunch = {
  agent: AgentHookWriteTarget
  revision: number
  claudeProfileHome?: string
  hermesProfile?: string | null
  /** A shell pin is only a selector. Null explicitly clears the selected account. */
  codexHomePin?: string | null
  codexHomePath?: string | null
  codexHooksPrepared?: boolean
}

export type WslRelayDistroState = {
  distro: string
  phase: 'starting' | 'running' | 'failed'
  child?: { kill: () => void }
  mux?: SshChannelMultiplexer
  guestHome?: string
  guestEndpointFilePath?: string
  claudeAgentViewDir?: string
  claudeConfigDir?: string
  opencodeOverlayDir?: string
  opencode2OverlayDir?: string
  piAgentDir?: string
  ompStatusExtension?: string
  startup?: Promise<void>
  installation?: Promise<void>
  waitingLaunches?: BoundedMap<string, WslHookLaunch>
  pendingInstalls?: Map<string, Promise<void>>
  recentInstalls?: Map<AgentHookWriteTarget, BoundedMap<string, number>>
  failures: number
  cooldownUntil: number
  connectedAt?: number
  restartTimer?: ReturnType<typeof setTimeout>
}

export function isCurrentWslHookLaunch(launch: WslHookLaunch): boolean {
  return launch.revision === wslHookLaunchRevision(launch.agent)
}

function launchKey(launch: WslHookLaunch): string {
  return JSON.stringify([
    launch.agent,
    launch.claudeProfileHome,
    launch.hermesProfile,
    launch.codexHomePin === undefined ? launch.codexHomePath : [launch.codexHomePin]
  ])
}

// Keep requests through transport retries only. Stopping the distro or switching hooks off drops them.
export function deferWslHookLaunch(state: WslRelayDistroState, launch: WslHookLaunch): void {
  if (!isCurrentWslHookLaunch(launch)) {
    return
  }
  const waiting = (state.waitingLaunches ??= new BoundedMap({ maxEntries: 64 }))
  waiting.set(launchKey(launch), launch)
}

export function forgetWslHookLaunch(state: WslRelayDistroState, launch: WslHookLaunch): void {
  state.waitingLaunches?.delete(launchKey(launch))
}

/** The config a relay served, kept across a stopped-distro drop so its restart brings it all back. */
export type WslRelayRestartSetup = Pick<
  WslRelayDistroState,
  | 'claudeAgentViewDir'
  | 'claudeConfigDir'
  | 'opencodeOverlayDir'
  | 'opencode2OverlayDir'
  | 'piAgentDir'
  | 'ompStatusExtension'
>
