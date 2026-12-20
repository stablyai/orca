import { PromiseSettlementWaiters } from '../../../shared/concurrency/promise-settlement-waiters'
import type {
  ProjectSecretCheckEntry,
  ProjectSecretReadinessResult
} from '../../../shared/project/secrets/project-secret-types'

export type SecretResolutionProgress = {
  beforeProtonPass?: Pick<ProjectSecretReadinessResult, 'entries' | 'resolvedEnv'>
}

export type SecretRunOptions = {
  signal?: AbortSignal
  progress?: SecretResolutionProgress
}

export function copyResult(result: ProjectSecretReadinessResult): ProjectSecretReadinessResult {
  return {
    ready: result.ready,
    entries: result.entries.map((entry) => ({ ...entry })),
    resolvedEnv: { ...result.resolvedEnv }
  }
}

export function recordPendingProtonPass(
  progress: SecretResolutionProgress | undefined,
  entries: ProjectSecretCheckEntry[],
  resolvedEnv: Record<string, string>,
  queries: readonly { name: string; required: boolean }[]
): void {
  if (progress) {
    progress.beforeProtonPass = {
      entries: [
        ...entries,
        ...queries.map(({ name, required }): ProjectSecretCheckEntry => ({
          name,
          required,
          providerKind: 'proton-pass',
          status: 'resolution-failed',
          error: 'Proton Pass lookup timed out.'
        }))
      ],
      resolvedEnv: { ...resolvedEnv }
    }
  }
}

export type SecretRun = {
  controller: AbortController
  waiters: PromiseSettlementWaiters<ProjectSecretReadinessResult>
  progress: SecretResolutionProgress
}

export function sharedSecretRun(
  runs: Map<string, SecretRun>,
  key: string,
  start: (options: SecretRunOptions) => Promise<ProjectSecretReadinessResult>,
  { signal, progress: caller }: SecretRunOptions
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
    const progress = {}
    const waiters = new PromiseSettlementWaiters(
      start({ signal: controller.signal, progress }),
      remove
    )
    run = { controller, waiters, progress }
    runs.set(key, run)
  }
  const { controller, waiters, progress } = run
  return waiters.wait({
    signal,
    onAbandon: () => {
      if (caller) {
        caller.beforeProtonPass = progress.beforeProtonPass
      }
      if (waiters.waiterCount === 0) {
        remove()
        controller.abort()
      }
    }
  })
}
