import type { TuiAgent } from '../../../../../../../../shared/agent-launch/catalog/tui-agent'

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
