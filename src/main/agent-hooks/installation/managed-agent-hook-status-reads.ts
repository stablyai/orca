import type {
  AgentHookInstallStatus,
  AgentHookTarget
} from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import {
  MANAGED_AGENT_HOOK_ASYNC_STATUS_READERS,
  MANAGED_AGENT_HOOK_STATUS_READERS
} from './managed-agent-hook-registry'

/**
 * The asked agents' statuses (all when omitted); one whose reader throws reads as an error,
 * or rejects the whole read with `rejectUnknown`.
 * Agents with an async reader parse their config off main.
 */
export async function readManagedAgentHookStatusesOffMain(
  agents?: readonly AgentHookTarget[],
  options: { rejectUnknown?: boolean } = {}
): Promise<AgentHookInstallStatus[]> {
  const readers = agents
    ? MANAGED_AGENT_HOOK_STATUS_READERS.filter(([agent]) => agents.includes(agent))
    : MANAGED_AGENT_HOOK_STATUS_READERS
  return await Promise.all(
    readers.map(async ([agent, getStatus]) => {
      try {
        const offMain = MANAGED_AGENT_HOOK_ASYNC_STATUS_READERS.find(([target]) => target === agent)
        return offMain ? await offMain[1]() : getStatus()
      } catch (error) {
        if (options.rejectUnknown) {
          throw error
        }
        const status: AgentHookInstallStatus = {
          agent,
          state: 'error',
          configPath: '',
          managedHooksPresent: false,
          detail: error instanceof Error ? error.message : String(error)
        }
        return status
      }
    })
  )
}
