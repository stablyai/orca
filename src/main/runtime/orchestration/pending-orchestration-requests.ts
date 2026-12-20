let pendingRequests = 0

export function hasPendingOrchestrationRequests(): boolean {
  return pendingRequests > 0
}

// An automatic restart drops the reply even when the worker itself survives.
export function trackOrchestrationRequest<T>(method: string, result: Promise<T>): Promise<T> {
  if (
    method !== 'orchestration.check' &&
    method !== 'orchestration.ask' &&
    method !== 'orchestration.workerStart' &&
    method !== 'orchestration.dispatch'
  ) {
    return result
  }
  pendingRequests++
  return result.finally(() => {
    pendingRequests--
  })
}
