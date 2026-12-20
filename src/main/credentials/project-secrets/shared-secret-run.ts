import { PromiseSettlementWaiters } from '../../../shared/concurrency/promise-settlement-waiters'
import type { ProjectSecretReadinessResult } from '../../../shared/project/secrets/project-secret-types'

export type SecretRun = {
  controller: AbortController
  waiters: PromiseSettlementWaiters<ProjectSecretReadinessResult>
}

export function sharedSecretRun(
  runs: Map<string, SecretRun>,
  key: string,
  start: (signal: AbortSignal) => Promise<ProjectSecretReadinessResult>,
  signal?: AbortSignal
): Promise<ProjectSecretReadinessResult> {
  signal?.throwIfAborted()
  let run = runs.get(key)
  const remove = () => {
    if (runs.get(key) === run) {
      runs.delete(key)
    }
  }
  if (!run) {
    const controller = new AbortController()
    const waiters = new PromiseSettlementWaiters(start(controller.signal), remove)
    run = { controller, waiters }
    runs.set(key, run)
  }
  const { controller, waiters } = run
  return waiters.wait({
    signal,
    onAbandon: () => {
      if (waiters.waiterCount === 0) {
        remove()
        controller.abort()
      }
    }
  })
}
