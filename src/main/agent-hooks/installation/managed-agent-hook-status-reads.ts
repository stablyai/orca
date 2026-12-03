import type {
  AgentHookInstallStatus,
  AgentHookTarget
} from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { MANAGED_AGENT_HOOK_TARGETS } from '../../../shared/agent-hook-listener/configuration/managed-agent-hook-targets'
import {
  readAgentHookStatusesOffMain,
  readCodexHookStatusOffMain
} from '../../codex/trust/project-trust/codex-project-trust-worker-client'

function unreadable(agent: AgentHookTarget, error: unknown): AgentHookInstallStatus {
  return {
    agent,
    state: 'error',
    configPath: '',
    managedHooksPresent: false,
    detail: error instanceof Error ? error.message : String(error)
  }
}

/**
 * The asked agents' statuses (all when omitted), every config parsed on a worker; Codex's read is
 * prepared on main first. When the worker can't answer, those agents read as errors, or the
 * whole read rejects with `rejectUnknown`.
 */
export async function readManagedAgentHookStatusesOffMain(
  agents: readonly AgentHookTarget[] = MANAGED_AGENT_HOOK_TARGETS.map((target) => target.agent),
  options: { rejectUnknown?: boolean } = {}
): Promise<AgentHookInstallStatus[]> {
  const others = agents.filter((agent) => agent !== 'codex')
  const [codex, rest] = await Promise.all([
    agents.includes('codex')
      ? readCodexHookStatusOffMain().then(
          (status) => [status],
          (error: unknown) => {
            if (options.rejectUnknown) {
              throw error
            }
            return [unreadable('codex', error)]
          }
        )
      : Promise.resolve([]),
    others.length === 0
      ? Promise.resolve([])
      : readAgentHookStatusesOffMain(others).catch((error: unknown) => {
          if (options.rejectUnknown) {
            throw error
          }
          return others.map((agent) => unreadable(agent, error))
        })
  ])
  return [...codex, ...rest]
}
