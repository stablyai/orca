// A bot's work rows' workers as orchestration reads them now, in one batch.
import type { WorkerLineage } from '../../runtime/orchestration/db/dispatch-context/worker-follow-up-lineage'
import { orchestrationReader } from '../../runtime/orchestration/db/reader-worker/orchestration-reader-client'
import { sessionWorkerIsWorking } from '#shared/orchestration-session-workers'
import { readServerOwnedWorkers } from './bot-work-server-owned-worker'
import type { BotWorkRuntime } from './bot-work-runtime'
import type { BotWorkWorker } from './bot-work-types'
import type { WorkerGuiKnown } from '../../runtime/orchestration/mailbox/senders/worker-gui-name'
import { isStructuredWorkerHandle } from '#shared/orchestration/workers/structured-worker-handle'
import { structuredWorkerIdentities } from '../../runtime/orchestration/terminal-authority/structured-sessions/structured-worker-identity'

function throwIfAborted(signal?: AbortSignal): void {
  signal?.throwIfAborted()
}

/** Each Dispatch's worker as its lineage's newest Dispatch, read in one batch; a server-owned one from
 *  this Orca's record of it. Null when its records are gone; left out when it can't be read. */
export async function readWorkers(
  runtime: BotWorkRuntime,
  dispatchIds: readonly string[],
  /** Filled with each read Dispatch's lineage (its newest Dispatch and resource). */
  lineageOf?: Map<string, WorkerLineage>,
  signal?: AbortSignal
): Promise<Map<string, BotWorkWorker | null>> {
  if (dispatchIds.length === 0) {
    return new Map()
  }
  throwIfAborted(signal)
  const db = runtime.parts.orchestration.getOrchestrationDb()
  // Every lineage and its Tasks/WorkerDispatches/FederatedDispatches in one batch on the reader thread:
  // no per-dispatch N+1 queries, and none of them on the runtime's thread.
  const { lineages, rows: prefetched } = await orchestrationReader().read(
    db,
    'workerLineageRows',
    { dispatchIds },
    signal
  )
  throwIfAborted(signal)
  for (const [id, lineage] of lineages) {
    lineageOf?.set(id, lineage)
  }
  const latestOf = new Map(
    dispatchIds.map((id) => {
      const latest = lineages.get(id)?.latest
      return [id, latest && (prefetched.tasks.has(latest.task_id) ? latest : null)] as const
    })
  )
  const readable = [...new Set([...latestOf.values()].flatMap((latest) => latest?.id ?? []))]
  const { readDispatchWorkers } =
    await import('../../runtime/rpc/methods/orchestration/worker/session-workers-method')
  throwIfAborted(signal)
  const workerReads = await readDispatchWorkers(runtime, readable, {
    lostTerminalsEnded: true,
    prefetched,
    signal
  })
  throwIfAborted(signal)
  function linkedPhaseKey(read: (typeof workerReads)[number] | undefined): string | undefined {
    if (!lineageOf || read?.state !== 'working' || read.host !== 'local') {
      return undefined
    }
    if (read.chatSessionId) {
      return structuredWorkerIdentities.getBySessionId(read.chatSessionId)?.sessionId
    }
    return read.paneKey && !isStructuredWorkerHandle(read.address) ? read.dispatchId : undefined
  }
  const reads = new Map(workerReads.map((entry) => [entry.dispatchId, entry]))
  // GUI labels share one naming snapshot and reuse the prefetched Dispatch rows: no point reads per worker.
  const guiEntries = new Map<string, WorkerGuiKnown>()
  for (const latest of latestOf.values()) {
    if (latest && !guiEntries.has(latest.id)) {
      guiEntries.set(latest.id, {
        dispatch: latest,
        federated: prefetched.federatedDispatches.has(latest.id)
      })
    }
  }
  const names = runtime.parts.mail?.orchestrationSenderNames
  const guis = names?.workerGuiMany?.([...guiEntries.values()]) ?? null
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
    const resting = read?.state === 'working' && !sessionWorkerIsWorking(read)
    // As in the chat tree, an open ask takes precedence over the background wait.
    const waitsOnBackground = resting && Boolean(read.backgroundWait) && !read.pendingQuestion
    const phaseKey = linkedPhaseKey(read)
    // Runtimes and test stubs that predate the GUI label answer none.
    const gui = guis ? guis.get(latest.id) : names?.workerGui?.(latest.id)
    workers.set(dispatchId, {
      dispatchId: latest.id,
      taskId: latest.task_id,
      title: read?.title ?? latest.task_id,
      guiLabel: gui?.label ?? null,
      guiTarget: gui?.target ?? null,
      agent: read?.agent ?? null,
      state: read?.state ?? 'unverifiable',
      idle: resting && !waitsOnBackground,
      waitsOnBackground,
      phaseKey,
      turnEnded:
        !!phaseKey && read?.activity === 'done' && !read.pendingQuestion && !read.backgroundWait,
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
    throwIfAborted(signal)
    const remoteWorkers = await readServerOwnedWorkers(runtime, remoteCandidateIds, signal).catch(
      (error) => {
        if (signal?.aborted) {
          throw error
        }
        return undefined
      }
    )
    throwIfAborted(signal)
    if (remoteWorkers) {
      for (const [id, worker] of remoteWorkers) {
        workers.set(id, worker)
      }
    }
  }
  return workers
}
