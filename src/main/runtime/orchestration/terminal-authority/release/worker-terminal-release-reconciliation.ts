import type { WorkerTerminalReleaseRuntime } from './worker-terminal-release-runtime'
import { inspectRemoteAttachment } from '../../legacy-remote/federation-attachment-observation'
import { releaseRemoteAttachment } from '../../legacy-remote/federated-worker-release-host'
import { completeWorkerTerminalRelease } from '../../../rpc/methods/orchestration/worker/release/worker-release-completion'

export type WorkerTerminalReleaseReconciliationResult = {
  attempted: number
  released: number
  pending: number
  unknown: number
  retained: number
}

export const MAX_WORKER_TERMINAL_RELEASE_RECOVERY_ATTEMPTS = 5

const EXHAUSTED_RECOVERY_REASON =
  'Bounded release cleanup retries were exhausted without confirming process exit.'

export type WorkerTerminalReleaseReconciliationOptions = {
  maxRecoveryAttempts?: number
}

type ActiveReconciliation = {
  rerunRequested: boolean
  maxRecoveryAttempts: number
  promise?: Promise<WorkerTerminalReleaseReconciliationResult>
}

const activeReconciliationByRuntime = new WeakMap<
  WorkerTerminalReleaseRuntime,
  ActiveReconciliation
>()

// Reconcile only requested/releasing resources; discovery must neither invent release intent nor widen an unresolved close.
export function reconcileRequestedWorkerTerminalReleases(
  runtime: WorkerTerminalReleaseRuntime,
  options?: WorkerTerminalReleaseReconciliationOptions
): Promise<WorkerTerminalReleaseReconciliationResult> {
  const maxRecoveryAttempts =
    options?.maxRecoveryAttempts ?? MAX_WORKER_TERMINAL_RELEASE_RECOVERY_ATTEMPTS
  const active = activeReconciliationByRuntime.get(runtime)
  if (active?.promise) {
    active.rerunRequested = true
    active.maxRecoveryAttempts = Math.min(active.maxRecoveryAttempts, maxRecoveryAttempts)
    return active.promise
  }
  const state: ActiveReconciliation = { rerunRequested: false, maxRecoveryAttempts }
  const reconciliation = runReconciliationPasses(runtime, state).finally(() => {
    if (activeReconciliationByRuntime.get(runtime) === state) {
      activeReconciliationByRuntime.delete(runtime)
    }
  })
  state.promise = reconciliation
  activeReconciliationByRuntime.set(runtime, state)
  return reconciliation
}

async function runReconciliationPasses(
  runtime: WorkerTerminalReleaseRuntime,
  state: ActiveReconciliation
): Promise<WorkerTerminalReleaseReconciliationResult> {
  const combined = emptyResult()
  do {
    state.rerunRequested = false
    const pass = await reconcileRequestedWorkerTerminalReleasesOnce(
      runtime,
      state.maxRecoveryAttempts
    )
    combined.attempted += pass.attempted
    combined.released += pass.released
    combined.pending += pass.pending
    combined.unknown += pass.unknown
    combined.retained += pass.retained
  } while (state.rerunRequested)
  if (combined.attempted > 0) {
    // Structured counts only; never transcript content or paths.
    console.info('[orchestration] worker terminal release reconciliation', combined)
  }
  return combined
}

async function reconcileRequestedWorkerTerminalReleasesOnce(
  runtime: WorkerTerminalReleaseRuntime,
  maxRecoveryAttempts: number
): Promise<WorkerTerminalReleaseReconciliationResult> {
  // Startup reconciles for everyone; a profile without a database has nothing to release.
  const db = runtime.getExistingOrchestrationDb()
  if (!db) {
    return emptyResult()
  }
  const backlog = db.listWorkerTerminalReleaseBacklog()
  const result = { ...emptyResult(), attempted: backlog.length }
  for (const resource of backlog) {
    if (resource.recovery_attempt_count >= maxRecoveryAttempts) {
      db.markWorkerTerminalReleaseUnknown(
        resource.id,
        resource.release_error ?? EXHAUSTED_RECOVERY_REASON
      )
      result.unknown += 1
      continue
    }
    try {
      const attachment = db.getRemoteDispatchAttachment(resource.owner_dispatch_id)
      const receipt = attachment
        ? await releaseRemoteAttachment({
            runtime,
            attachment,
            observation: await inspectRemoteAttachment(runtime, resource.owner_dispatch_id),
            mode: 'recovery'
          })
        : await completeWorkerTerminalRelease({
            runtime,
            db,
            dispatchId: resource.owner_dispatch_id,
            resource,
            mode: 'recovery'
          })
      if (receipt.state === 'released' || receipt.state === 'already_released') {
        result.released += 1
      } else if (receipt.state === 'release_pending') {
        const pendingReason = receipt.lastError ?? receipt.recovery
        if (pendingReason) {
          db.recordWorkerTerminalReleasePendingReason(resource.id, pendingReason)
        }
        const current = db.getWorkerTerminalResource(resource.id)
        if (current && current.recovery_attempt_count >= maxRecoveryAttempts) {
          db.markWorkerTerminalReleaseUnknown(
            resource.id,
            current.release_error ?? pendingReason ?? EXHAUSTED_RECOVERY_REASON
          )
          result.unknown += 1
        } else {
          result.pending += 1
        }
      } else if (receipt.state === 'release_unknown') {
        result.unknown += 1
      } else {
        result.retained += 1
      }
    } catch (error) {
      // Archive or endpoint failure: record bounded attempt and preserve state + reason for recovery.
      const reason = error instanceof Error ? error.message : String(error)
      console.warn('[orchestration] worker terminal release retry failed', {
        resourceId: resource.id,
        dispatchId: resource.owner_dispatch_id,
        error: reason
      })
      const updated = db.recordWorkerTerminalRecoveryAttempt(resource.id)
      db.recordWorkerTerminalReleasePendingReason(resource.id, reason)
      if (updated && updated.recovery_attempt_count >= maxRecoveryAttempts) {
        db.markWorkerTerminalReleaseUnknown(resource.id, reason)
        result.unknown += 1
      } else {
        result.pending += 1
      }
    }
  }
  return result
}

function emptyResult(): WorkerTerminalReleaseReconciliationResult {
  return { attempted: 0, released: 0, pending: 0, unknown: 0, retained: 0 }
}
