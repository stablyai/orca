import type { AgentHookWriteTarget } from '#shared/agent-hook-listener/configuration/agent-hook-consent'
import type { SshChannelMultiplexer } from '../../ssh/protocol/ssh-channel-multiplexer'

export type WslRelayDistroState = {
  distro: string
  phase: 'starting' | 'running' | 'failed'
  child?: { kill: () => void }
  mux?: SshChannelMultiplexer
  guestHome?: string
  codexHomePath?: string
  guestEndpointFilePath?: string
  claudeAgentViewDir?: string
  claudeConfigDir?: string
  opencodeOverlayDir?: string
  opencode2OverlayDir?: string
  piAgentDir?: string
  ompStatusExtension?: string
  pendingInstalls: Map<AgentHookWriteTarget, string | undefined>
  startup?: Promise<void>
  installation?: Promise<void>
  failures: number
  cooldownUntil: number
  connectedAt?: number
  restartTimer?: ReturnType<typeof setTimeout>
}

/** The config a relay served, kept across a stopped-distro drop so its restart brings it all back. */
export type WslRelayRestartSetup = Pick<
  WslRelayDistroState,
  | 'codexHomePath'
  | 'claudeAgentViewDir'
  | 'claudeConfigDir'
  | 'opencodeOverlayDir'
  | 'opencode2OverlayDir'
  | 'piAgentDir'
  | 'ompStatusExtension'
>
