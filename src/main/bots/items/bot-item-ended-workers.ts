// Reads how linked workers ended from orchestration, for their items to keep (bot-item-worker-runs.ts).
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { exposeUtcTimestamp } from '../../runtime/orchestration/db/utc-timestamp'
import { lineageAncestors } from './bot-item-dispatch-facts'
import type { BotItemLinkJoin } from './bot-items-link-join'
import { ENDED_STATES, type BotItemWorkerRun } from './bot-item-kept-worker'

const isOpenDispatch = (db: OrchestrationDb, dispatchId: string): boolean => {
  const status = db.dispatches.getDispatchContextById(dispatchId)?.status
  return status === 'pending' || status === 'dispatched'
}

function epochMs(timestamp: string | null | undefined): number | null {
  const parsed = timestamp ? Date.parse(exposeUtcTimestamp(timestamp) ?? timestamp) : Number.NaN
  return Number.isFinite(parsed) ? parsed : null
}

function earlierRunsMs(db: OrchestrationDb, latest: string, ref: string): number {
  const lineage = lineageAncestors(db, latest)
  return lineage.slice(1, lineage.indexOf(ref) + 1).reduce((total, id) => {
    const row = db.dispatches.getDispatchContextById(id)
    const started = epochMs(row?.dispatched_at ?? row?.created_at)
    const settled = epochMs(row?.completed_at)
    return started === null || settled === null ? total : total + Math.max(0, settled - started)
  }, 0)
}

/** The ends to keep for these links, each read at `dispatchId`, a Dispatch on the linked one's chain.
 *  `unread` are the links whose end is not known: a failed read, an unverified worker, or a chain still
 *  running. A worker with no record left is in neither. */
export async function readEndedWorkerRuns(
  join: Pick<BotItemLinkJoin, 'readLinkedWorkers' | 'linkView'>,
  db: OrchestrationDb,
  workers: readonly { ref: string; dispatchId: string }[]
): Promise<{ runs: BotItemWorkerRun[]; unread: string[] }> {
  const ended = workers.filter(({ dispatchId }) => !isOpenDispatch(db, dispatchId))
  const unread = workers.filter((worker) => !ended.includes(worker)).map(({ ref }) => ref)
  if (ended.length === 0) {
    return { runs: [], unread }
  }
  const reads = await join.readLinkedWorkers(
    ended.map(({ dispatchId }) => dispatchId),
    { pullRequests: false }
  )
  const runs = ended.flatMap(({ ref, dispatchId }) => {
    const view = join.linkView(
      { itemUid: '', kind: 'dispatch', ref: dispatchId, addedEvent: 0 },
      reads.get(dispatchId)
    )
    const state =
      view.kind === 'dispatch' ? ENDED_STATES.find((entry) => entry === view.state) : undefined
    if (view.kind !== 'dispatch' || !state || view.startedAt === null) {
      if (view.kind === 'dispatch' && view.state !== 'missing') {
        unread.push(ref)
      }
      return []
    }
    const latest = view.latest ?? dispatchId
    return [
      {
        ref,
        dispatchId: latest,
        state,
        title: view.title,
        agent: view.agent ?? null,
        host: view.host,
        hostEnvironmentId: view.hostEnvironmentId ?? null,
        startedAt: view.startedAt,
        settledAt: view.settledAt,
        earlierRunsMs: earlierRunsMs(db, latest, ref),
        reportSubject: view.report?.subject ?? null,
        reason: view.reason ?? null
      }
    ]
  })
  return { runs, unread }
}
