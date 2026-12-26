import type { AgentHookWriteTarget } from '#shared/agent-hook-listener/configuration/agent-hook-consent'
import type { AgentHookSource } from '#shared/agent-hook-listener/transport/agent-hook-relay'

export type HookServerStartOptions = {
  env?: string
  userDataPath?: string
  endpointNamespace?: string
  statusHooksEnabled?: boolean
  allowLocalHook?: (agent: AgentHookSource | 'openclaude', paneKey?: string) => boolean
  hookPaneAgent?: (paneKey: string) => 'claude' | 'openclaude' | undefined
  /** Set only while a new profile awaits its first CLI hook; hears the pane of each live local status row applied. */
  firstLocalHook?: (paneKey: string, agent?: AgentHookWriteTarget) => void
  /** Restore state but accept no agent until `openHeldIngress`: an update candidate must not take work before its cutover commits. */
  holdIngress?: boolean
}
