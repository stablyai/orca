import type { AgentHookWriteTarget } from '#shared/agent-hook-listener/configuration/agent-hook-consent'
import type { AgentHookSource } from '#shared/agent-hook-listener/transport/agent-hook-relay'

export type HookServerStartOptions = {
  env?: string
  userDataPath?: string
  endpointNamespace?: string
  statusHooksEnabled?: boolean
  allowLocalHook?: (agent: AgentHookSource | 'openclaude', paneKey?: string) => boolean
  hookPaneAgent?: (paneKey: string) => 'claude' | 'openclaude' | undefined
  /** Reports the admitted agent for each live local status row. */
  firstLocalHook?: (paneKey: string, agent?: AgentHookWriteTarget) => void
  /** Restore state but accept no agent until `openHeldIngress`: an update candidate must not take work before its cutover commits. */
  holdIngress?: boolean
}
