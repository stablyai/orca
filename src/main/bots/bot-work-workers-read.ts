// A bot's work rows' workers as orchestration reads them now, in one batch.
import type { WorkerLineage } from '../runtime/orchestration/db/dispatch-context/worker-follow-up-lineage'
import {
  batchReadDispatchWorkerRows,
  batchResolveWorkerLineages
} from '../runtime/orchestration/db/dispatch-context/batch-worker-lineage'
import { sessionWorkerIsWorking } from '../../shared/orchestration-session-workers'
import { readServerOwnedWorkers } from './bot-work-server-owned-worker'
import { readWorkerOnOwningServer } from './bot-work-owner-server-read'
import type { BotWorkRuntime } from './bot-work-runtime'
import type { BotWorkWorker } from './bot-work-types'

/** Each Dispatch's worker as its lineage's newest Dispatch, read in one batch; a server-owned one from
 *  this Orca's record of it. Null when its records are gone; left out when it can't be read. */
export async function readWorkers(
  runtime: BotWorkRuntime,
  dispatchIds: readonly string[],
  /** Filled with each read Dispatch's lineage (its newest Dispatch and resource). */
  lineageOf?: Map<string, WorkerLineage>
): Promise<Map<string, BotWorkWorker | null>> {
  const db = runtime.getOrchestrationDb()
  // Batch-resolve every lineage and its Tasks/WorkerDispatches/FederatedDispatches up front to avoid
  // per-dispatch N+1 synchronous SQLite queries inside MessagePort microtasks.
  const { lineages, dispatches } = batchResolveWorkerLineages(db, dispatchIds)
  const latestTaskIds: string[] = []
  for (const id of dispatchIds) {
    const lineage = lineages.get(id)
    if (lineage) {
      lineageOf?.set(id, lineage)
      latestTaskIds.push(lineage.latest.task_id)
    }
  }
  const latestIds = [...new Set(dispatchIds.flatMap((id) => lineages.get(id)?.latest.id ?? []))]
  const prefetched = batchReadDispatchWorkerRows(db, latestIds, {
    existingDispatches: dispatches,
    extraTaskIds: latestTaskIds,
    includeTaskResults: false
  })
  const latestOf = new Map(
    dispatchIds.map((id) => {
      const latest = lineages.get(id)?.latest
      return [id, latest && (prefetched.tasks.has(latest.task_id) ? latest : null)] as const
    })
  )
  const readable = [...new Set([...latestOf.values()].flatMap((latest) => latest?.id ?? []))]
  const { readDispatchWorkers } =
    await import('../runtime/rpc/methods/orchestration/worker/session-workers-method')
  const workerReads = await readDispatchWorkers(runtime, readable, {
    lostTerminalsEnded: true,
    prefetched
  })
  const reads = new Map(workerReads.map((entry) => [entry.dispatchId, entry]))
  const workers = new Map<string, BotWorkWorker | null>()
  const remoteCandidateIds: string[] = []
  for (const [dispatchId, latest] of latestOf) {
    if (!latest) {
      if (latest === null) {
        workers.set(dispatchId, null)
      } else {
        remoteCandidateIds.push(dispatchId)
      }
      continue
    }
    const read = reads.get(latest.id)
    const durable = prefetched.workerDispatches.get(latest.id)
    const federated = prefetched.federatedDispatches.get(latest.id)
    workers.set(dispatchId, {
      dispatchId: latest.id,
      taskId: latest.task_id,
      title: read?.title ?? latest.task_id,
      agent: read?.agent ?? null,
      state: read?.state ?? 'unverifiable',
      idle: read ? read.state === 'working' && !sessionWorkerIsWorking(read) : false,
      ...(read?.progressNote
        ? { progressNote: read.progressNote, progressUpdatedAt: read.progressUpdatedAt ?? null }
        : {}),
      stopped: durable?.state === 'stopped' || durable?.state === 'abandoned',
      // Only the start itself: a continued worker ran, whatever its newest follow-up did.
      startFailed:
        latest.id === dispatchId &&
        (read?.state ?? durable?.state) === 'failed' &&
        !durable?.agent_terminal_handle,
      host: federated?.environment_id ?? 'local',
      hostName: federated?.environment_name ?? null,
      worktreeId: read?.worktreeId ?? durable?.worktree_id ?? null,
      startedAt: read?.startedAt ?? Date.now(),
      settledAt: read?.settledAt ?? null
    })
  }
  if (remoteCandidateIds.length > 0) {
    const remoteWorkers = await readServerOwnedWorkers(runtime, remoteCandidateIds).catch(
      () => undefined
    )
    if (remoteWorkers) {
      // A record still running may lag its server (a follow-up, or a state that never came home):
      // the server's own word, read in parallel; an unread one keeps the record.
      await Promise.all(
        [...remoteWorkers].map(async ([id, worker]) => {
          const read =
            worker && worker.state === 'working'
              ? await readWorkerOnOwningServer(runtime, worker)
              : undefined
          workers.set(id, read ?? worker)
        })
      )
    }
  }
  return workers
}
