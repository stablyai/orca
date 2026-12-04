import type { AgentHookTarget } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'

const activeWriters = new Map<AgentHookTarget, Set<Promise<unknown>>>()
const activeRemovals = new Map<AgentHookTarget, Promise<unknown>>()

export async function trackWslGuestHookWriter<T>(
  agent: AgentHookTarget,
  write: () => Promise<T>
): Promise<T> {
  const removal = activeRemovals.get(agent)
  const writer = removal ? removal.then(write, write) : Promise.resolve().then(write)
  const active = activeWriters.get(agent) ?? new Set<Promise<unknown>>()
  active.add(writer)
  activeWriters.set(agent, active)
  try {
    return await writer
  } finally {
    active.delete(writer)
    if (!active.size) {
      activeWriters.delete(agent)
    }
  }
}

export async function runWslGuestHookRemoval<T>(
  agents: readonly AgentHookTarget[],
  remove: () => Promise<T>
): Promise<T> {
  // Capture earlier writers before later installs start waiting for this removal.
  const preceding = agents
    .flatMap((agent) => [activeRemovals.get(agent), ...(activeWriters.get(agent) ?? [])])
    .filter((operation) => operation !== undefined)
  const removal = Promise.allSettled(preceding).then(remove)
  for (const agent of agents) {
    activeRemovals.set(agent, removal)
  }
  try {
    return await removal
  } finally {
    for (const agent of agents) {
      if (activeRemovals.get(agent) === removal) {
        activeRemovals.delete(agent)
      }
    }
  }
}
