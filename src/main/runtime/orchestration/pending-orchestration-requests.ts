// `send` starts a worker when it reaches a finished one. `check` and `ask` are left out: a cut wait leaves its mail saved, and a waiter that loops would hold updates off forever.
const HELD_METHODS = new Set([
  'orchestration.workerStart',
  'orchestration.dispatch',
  'orchestration.federationAttachStart',
  'orchestration.send'
])
let pendingRequests = 0

export function hasPendingOrchestrationRequests(): boolean {
  return pendingRequests > 0
}

export function trackOrchestrationRequest<T>(method: string, result: Promise<T>): Promise<T> {
  if (!HELD_METHODS.has(method)) {
    return result
  }
  pendingRequests++
  return result.finally(() => {
    pendingRequests--
  })
}
