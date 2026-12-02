import type {
  AgentHookInstallStatus,
  AgentHookTarget
} from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { MANAGED_AGENT_HOOK_STATUS_READERS } from './managed-agent-hook-registry'

/** The worker's half of a status read: each asked agent's config read and parsed off main. */
export function readAgentHookStatusesHere(
  agents: readonly AgentHookTarget[]
): Promise<AgentHookInstallStatus[]> {
  return Promise.all(
    MANAGED_AGENT_HOOK_STATUS_READERS.filter(([agent]) => agents.includes(agent)).map(
      async ([agent, getStatus]) => {
        try {
          return await getStatus()
        } catch (error) {
          return {
            agent,
            state: 'error',
            configPath: '',
            managedHooksPresent: false,
            detail: error instanceof Error ? error.message : String(error)
          }
        }
      }
    )
  )
}
