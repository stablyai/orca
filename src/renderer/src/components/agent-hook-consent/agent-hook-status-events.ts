const listeners = new Set<() => void>()
let decisionsInFlight = 0

/** Runs an Install or Remove, then tells open Settings rows to re-read disk once it is final. */
export async function trackAgentHookDecision<T>(run: () => Promise<T>): Promise<T> {
  decisionsInFlight += 1
  try {
    return await run()
  } finally {
    decisionsInFlight -= 1
    for (const listener of listeners) {
      listener()
    }
  }
}

/** While a decision runs, its answer reaches settings before disk is final; its finish re-reads. */
export function isAgentHookDecisionInFlight(): boolean {
  return decisionsInFlight > 0
}

export function onAgentHookStatusesChanged(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
