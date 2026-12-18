// Checks of an agent's own CLI and updates of it never overlap on this host, except a Grok release
// lookup that outlives the 10 s its check waits.

import type {
  AgentCliUpdateAgent,
  AgentCliUpdateRunResult
} from '../../shared/agent-launch/installation/agent-cli-update'
import type { AgentCliCheck } from './agent-cli-channel-lag'

type Gate = {
  checks: Set<Promise<unknown>>
  update: Promise<unknown> | null
  lastRead: AgentCliCheck
}

// One per supported agent, kept for the process lifetime.
const gates = new Map<AgentCliUpdateAgent, Gate>()

function gateFor(agent: AgentCliUpdateAgent): Gate {
  let gate = gates.get(agent)
  if (!gate) {
    gate = { checks: new Set(), update: null, lastRead: null }
    gates.set(agent, gate)
  }
  return gate
}

/** Runs `check`; while an update of `agent` is running or waiting, its last finished check answers. */
export async function checkThroughGate(
  agent: AgentCliUpdateAgent,
  check: () => Promise<AgentCliCheck>
): Promise<AgentCliCheck> {
  const gate = gateFor(agent)
  if (gate.update) {
    return gate.lastRead
  }
  const running = check()
  gate.checks.add(running)
  try {
    const read = await running
    gate.lastRead = read
    return read
  } finally {
    gate.checks.delete(running)
  }
}

/** Runs `update` after the agent's running checks finish; no new one starts until it ends. */
export async function updateThroughGate(
  agent: AgentCliUpdateAgent,
  update: () => Promise<AgentCliUpdateRunResult>
): Promise<AgentCliUpdateRunResult> {
  const gate = gateFor(agent)
  const running = Promise.allSettled(gate.checks).then(update)
  gate.update = running
  try {
    const result = await running
    if (result.ok) {
      // The read from before it no longer describes the CLI.
      gate.lastRead = null
    }
    return result
  } finally {
    if (gate.update === running) {
      gate.update = null
    }
  }
}
