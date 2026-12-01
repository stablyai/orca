import type { WorkerTerminalReleaseRuntime } from './worker-terminal-release-runtime'
import { inspectRemoteAttachment } from '../../legacy-remote/federation-attachment-observation'
import { releaseRemoteAttachment } from '../../legacy-remote/federated-worker-release-host'
import { completeWorkerTerminalRelease } from '../../../rpc/methods/orchestration/worker/release/worker-release-completion'
import { readWorkerTerminalReleaseAttempt } from '../../db/worker-terminal/worker-terminal-release-attempt'

export type WorkerTerminalReleaseReconciliationResult = {
  attempted: number
  released: number
  pending: number
  unknown: number
  retained: number
}

type ActiveReconciliation = {
  rerunRequested: boolean
  promise?: Promise<WorkerTerminalReleaseReconciliationResult>
}

const activeReconciliationByRuntime = new WeakMap<
  WorkerTerminalReleaseRuntime,
  ActiveReconciliation
>()

// Reconcile only requested/releasing resources; discovery must neither invent release intent nor widen an unresolved close.
export function reconcileRequestedWorkerTerminalReleases(
  runtime: WorkerTerminalReleaseRuntime
): Promise<WorkerTerminalReleaseReconciliationResult> {
  const active = activeReconciliationByRuntime.get(runtime)
  if (active?.promise) {
    active.rerunRequested = true
    return active.promise
  }
  const state: ActiveReconciliation = { rerunRequested: false }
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
    const pass = await reconcileRequestedWorkerTerminalReleasesOnce(runtime)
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
  runtime: WorkerTerminalReleaseRuntime
): Promise<WorkerTerminalReleaseReconciliationResult> {
  // Startup reconciles for everyone; a profile without a database has nothing to release.
  const db = runtime.getExistingOrchestrationDb()
  if (!db) {
    return emptyResult()
  }
  const backlog = db.listWorkerTerminalReleaseBacklog()
  const result = { ...emptyResult(), attempted: backlog.length }
  for (const candidate of backlog) {
    // The backlog is a snapshot, and earlier candidates awaited: drive each row as it is now.
    const resource = db.getWorkerTerminalResource(candidate.id)
    if (
      !resource ||
      (resource.release_state !== 'requested' && resource.release_state !== 'releasing')
    ) {
      result.attempted -= 1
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
            admittedAttempt: readWorkerTerminalReleaseAttempt(db, resource.id),
            mode: 'recovery'
          })
      if (receipt.state === 'released' || receipt.state === 'already_released') {
        result.released += 1
      } else if (receipt.state === 'release_pending') {
        result.pending += 1
      } else if (receipt.state === 'release_unknown') {
        result.unknown += 1
      } else {
        result.retained += 1
      }
    } catch (error) {
      // Archive or endpoint failure: durable intent stays requested; a later discovery retries.
      console.warn('[orchestration] worker terminal release retry failed', {
        resourceId: resource.id,
        dispatchId: resource.owner_dispatch_id,
        error: error instanceof Error ? error.message : String(error)
      })
      result.pending += 1
    }
  }
  return result
}

function emptyResult(): WorkerTerminalReleaseReconciliationResult {
  return { attempted: 0, released: 0, pending: 0, unknown: 0, retained: 0 }
}
