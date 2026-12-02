import type { AgentHookTarget } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'

const activeWriters = new Map<AgentHookTarget, Set<Promise<unknown>>>()

export async function trackWslGuestHookWriter<T>(
  agent: AgentHookTarget,
  write: () => Promise<T>
): Promise<T> {
  const writer = Promise.resolve().then(write)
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

export async function waitForWslGuestHookWriters(
  agents: readonly AgentHookTarget[]
): Promise<void> {
  await Promise.allSettled(agents.flatMap((agent) => [...(activeWriters.get(agent) ?? [])]))
}
