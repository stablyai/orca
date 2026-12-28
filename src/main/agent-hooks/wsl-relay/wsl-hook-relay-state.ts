import type { BoundedMap } from '#shared/collections/bounded-map'
import type { AgentHookWriteTarget } from '#shared/agent-hook-listener/configuration/agent-hook-consent'
import type { SshChannelMultiplexer } from '../../ssh/protocol/ssh-channel-multiplexer'

export type WslHookLaunch = {
  agent: AgentHookWriteTarget
  claudeProfileHome?: string
  hermesProfile?: string | null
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
  pendingInstalls?: Map<string, Promise<void>>
  recentInstalls?: Map<AgentHookWriteTarget, BoundedMap<string, number>>
  failures: number
  cooldownUntil: number
  connectedAt?: number
  restartTimer?: ReturnType<typeof setTimeout>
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
