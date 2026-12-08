import type { TuiAgent } from '../../../../../../../../shared/agent-launch/catalog/tui-agent'
import type { WorkerStartInput } from '../worker-start-input'

/** An attached tester's or reviewer's role, for its terminal launch. */
export function attachedRoleOf(params: WorkerStartInput): {
  attachedRole?: 'tester' | 'reviewer'
} {
  return params.with && (params.role === 'tester' || params.role === 'reviewer')
    ? { attachedRole: params.role }
    : {}
}

export function requirePlacement<T>(placement: T | undefined): T {
  if (!placement) {
    throw new Error('Worker topology did not resolve a placement.')
  }
  return placement
}

export function requireAgent(agent: TuiAgent | undefined): TuiAgent {
  if (!agent) {
    throw new Error('Worker topology did not resolve an agent.')
  }
  return agent
}
