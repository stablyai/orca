let pendingRequests = 0

export function hasPendingOrchestrationRequests(): boolean {
  return pendingRequests > 0
}

// `check` and `ask` are left out: a cut wait leaves its mail saved, and a waiter that loops would hold updates off forever.
export function trackOrchestrationRequest<T>(method: string, result: Promise<T>): Promise<T> {
  if (method !== 'orchestration.workerStart' && method !== 'orchestration.dispatch') {
    return result
  }
  pendingRequests++
  return result.finally(() => {
    pendingRequests--
  })
}
