const listeners = new Set<(agents: readonly string[]) => void>()
let decisionsInFlight = 0

/** Runs an Install or Remove, then tells open Settings rows to re-read those agents once disk is final. */
export async function trackAgentHookDecision<T>(
  agents: readonly string[],
  run: () => Promise<T>
): Promise<T> {
  decisionsInFlight += 1
  try {
    return await run()
  } finally {
    decisionsInFlight -= 1
    for (const listener of listeners) {
      listener(agents)
    }
  }
}

/** While a decision runs, its answer reaches settings before disk is final; its finish re-reads. */
export function isAgentHookDecisionInFlight(): boolean {
  return decisionsInFlight > 0
}

export function onAgentHookStatusesChanged(
  listener: (agents: readonly string[]) => void
): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
