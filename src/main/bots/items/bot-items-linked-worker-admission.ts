// Which finished workers a linked-worker read may keep: a lineage that a fingerprint of its newest
// Dispatch can stand for. Anything else (a terminal handed to another Dispatch, a long chain) reads live.
import type { WorkerLineage } from '../../runtime/orchestration/db/dispatch-context/worker-follow-up-lineage'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { parseWorkerTerminalPriorOwnerIds } from '../../runtime/orchestration/db/pane-key-match'
import type { BotWorkWorker } from '../work/bot-work-types'
import type { LinkedWorkerState } from './bot-items-linked-worker-states'

const FINISHED_STATES = new Set<BotWorkWorker['state']>(['completed', 'failed', 'stopped'])
/** Follow-ups a kept read may span; a longer chain reads live. */
const CHAIN_MAX = 32

export type KeptWorkerEntry = {
  worker: BotWorkWorker
  report: LinkedWorkerState['report'] | undefined
  bodyOmitted?: boolean
  dispatchId: string
  resourceId: string | null
  notedBy: readonly string[]
  print: number
  reason: string | null
  checkedAt: string
  chars: number
}

/** A finished worker waiting to be kept: ids and its projected read only, never the rows it came from. */
export type Finished = {
  ref: string
  worker: BotWorkWorker
  bodyOmitted?: boolean
  /** Undefined: past the report budget. */
  report: LinkedWorkerState['report'] | undefined
  reason: string | null
  latestId: string
  /** Its resource and every Dispatch that ever owned it; null with none. */
  resource: { id: string; owners: readonly string[] } | null
}

/** A worker that may be kept: local, finished, its newest Dispatch settled and its terminal released. */
export function finishedOf(
  ref: string,
  worker: BotWorkWorker,
  report: LinkedWorkerState['report'] | undefined,
  reason: string | null,
  lineage: WorkerLineage | undefined
): Finished | null {
  const resource = lineage?.resource
  if (
    !lineage ||
    worker.host !== 'local' ||
    lineage.latest.status === 'pending' ||
    lineage.latest.status === 'dispatched' ||
    !FINISHED_STATES.has(worker.state) ||
    // A worker still on a pane reads as the fleet sees every Dispatch on it, so it stays live.
    (resource && resource.ownership_state !== 'released')
  ) {
    return null
  }
  // A plain chain's terminal had at most CHAIN_MAX owners; a longer history reads live, unparsed.
  if (resource && holdsMoreThan(resource.prior_owner_dispatch_ids, CHAIN_MAX)) {
    return null
  }
  const prior = resource ? parseWorkerTerminalPriorOwnerIds(resource.prior_owner_dispatch_ids) : []
  if (prior === null) {
    return null
  }
  return {
    ref,
    worker,
    report,
    reason,
    latestId: lineage.latest.id,
    resource: resource
      ? {
          id: resource.id,
          owners: [resource.origin_dispatch_id, resource.owner_dispatch_id, ...prior]
        }
      : null
  }
}

/** The Dispatches from `ref` to its newest by follow-ups alone, its terminal never owned outside them;
 *  null otherwise. A Dispatch has at most one follow-up, so only the newest can gain one, which the
 *  fingerprint checks; a lineage that took another path would need the whole walk mirrored. */
export function plainChain(db: OrchestrationDb, finished: Finished): string[] | null {
  const chain = [finished.latestId]
  for (let id = finished.latestId; id !== finished.ref;) {
    let parent: string | null | undefined
    try {
      parent = db.dispatches.getDispatchContextById(id)?.follow_up_of_dispatch_id
    } catch {
      // Unreadable: it reads live, and keeping goes on for the rest.
      return null
    }
    if (!parent || chain.length >= CHAIN_MAX) {
      return null
    }
    chain.push(parent)
    id = parent
  }
  const members = new Set(chain)
  return finished.resource?.owners.some((owner) => !members.has(owner)) ? null : chain
}

/** Whether a JSON array of strings has more than `max` entries, scanning only as far as entry max + 1. */
function holdsMoreThan(json: string, max: number): boolean {
  let entries = 0
  let inString = false
  for (let i = 0; i < json.length; i++) {
    const c = json[i]
    if (inString) {
      if (c === '\\') {
        i++
      } else if (c === '"') {
        inString = false
      }
    } else if (c === '"') {
      inString = true
      entries += 1
      if (entries > max) {
        return true
      }
    }
  }
  return false
}

/** The first `count` values, read straight off the iterator: a long queue is never copied whole. */
export function firstOf<T>(values: Iterable<T>, count: number): T[] {
  const first: T[] = []
  for (const value of values) {
    if (first.length >= count) {
      break
    }
    first.push(value)
  }
  return first
}

export function reportLength(report: LinkedWorkerState['report'] | undefined): number {
  return report ? report.subject.length + (report.body?.length ?? 0) : 0
}

/** A finished worker queued for deferred caching together with the write sequence when its read began. */
export type PendingFinished = {
  item: Finished
  readStartSeq: number
}

export function finishedDispatchIds(item: Finished): string[] {
  return [
    item.ref,
    item.latestId,
    item.worker.dispatchId,
    ...(item.resource ? item.resource.owners : [])
  ]
}

/** Partition hits into untouched entries vs refs whose lineage changed and must be re-read,
 *  also pulling in any uncached refs in `workers` that share a changed worker so all links agree. */
export function partitionChangedHits<
  TKept extends { dispatchId: string; notedBy: readonly string[] }
>(
  hits: readonly (readonly [string, TKept])[],
  changedRefs: ReadonlySet<string>,
  workers: Map<string, BotWorkWorker | null>,
  lineageOf: ReadonlyMap<string, WorkerLineage>
): { used: [string, TKept][]; rereadRefs: string[] } {
  const affectedIds = new Set<string>()
  const record = (ref: string, kept: TKept): void => {
    affectedIds.add(ref)
    affectedIds.add(kept.dispatchId)
    for (const id of kept.notedBy) {
      affectedIds.add(id)
    }
  }
  for (const [ref, kept] of hits) {
    if (changedRefs.has(ref)) {
      record(ref, kept)
    }
  }
  const rereadSet = new Set<string>()
  const used: [string, TKept][] = []
  for (const [ref, kept] of hits) {
    if (
      changedRefs.has(ref) ||
      affectedIds.has(kept.dispatchId) ||
      kept.notedBy.some((id) => affectedIds.has(id))
    ) {
      rereadSet.add(ref)
      record(ref, kept)
    } else {
      used.push([ref, kept])
    }
  }
  for (const [ref, worker] of workers) {
    const latestId = lineageOf.get(ref)?.latest.id
    if (
      affectedIds.has(ref) ||
      (worker !== null && affectedIds.has(worker.dispatchId)) ||
      (latestId !== undefined && affectedIds.has(latestId))
    ) {
      workers.delete(ref)
      rereadSet.add(ref)
    }
  }
  return { used, rereadRefs: [...rereadSet] }
}

/** Assemble projected states and collect cache-eligible finished workers from a batch read. */
export function collectReadStatesAndFinished(args: {
  used: readonly (readonly [
    string,
    {
      worker: BotWorkWorker
      report: LinkedWorkerState['report'] | undefined
      reason: string | null
      bodyOmitted?: boolean
    }
  ])[]
  workers: ReadonlyMap<string, BotWorkWorker | null>
  reports: ReadonlyMap<string, LinkedWorkerState['report']>
  reasons: ReadonlyMap<string, string | null>
  lineageOf: ReadonlyMap<string, WorkerLineage>
  keptChars: number
  maxReportChars: number
  includeReports?: boolean
  includeReportBody?: boolean
}): { states: Map<string, LinkedWorkerState | null>; finished: Finished[] } {
  const states = new Map<string, LinkedWorkerState | null>()
  const compact = args.includeReportBody === false
  const project = (report: LinkedWorkerState['report'] | undefined) =>
    compact && report ? { subject: report.subject, body: null } : report
  for (const [ref, kept] of args.used) {
    const report =
      kept.report === undefined || (!compact && kept.bodyOmitted)
        ? args.reports.get(kept.worker.dispatchId)
        : kept.report
    states.set(ref, { worker: kept.worker, report: project(report) ?? null, reason: kept.reason })
  }
  const finished: Finished[] = []
  let pendingChars = 0
  for (const [ref, worker] of args.workers) {
    if (!worker) {
      states.set(ref, null)
      continue
    }
    const omitReport = args.includeReports === false
    const read = worker.host === 'local' && !omitReport ? args.reports.get(worker.dispatchId) : null
    const reason = args.reasons.get(worker.dispatchId) ?? null
    states.set(ref, { worker, report: project(read) ?? null, reason })
    const fits = (size: number) => args.keptChars + pendingChars + size <= args.maxReportChars
    const omitBody = read != null && (compact || (read.body != null && !fits(reportLength(read))))
    const candidate = omitBody ? { subject: read.subject, body: null } : read
    const kept = !omitReport && fits(reportLength(candidate)) ? candidate : undefined
    const item =
      read === undefined ? null : finishedOf(ref, worker, kept, reason, args.lineageOf.get(ref))
    if (item) {
      item.bodyOmitted = omitBody
      pendingChars += reportLength(kept)
      finished.push(item)
    }
  }
  return { states, finished }
}

export function buildKeptWorkerEntry(
  item: Finished,
  chain: readonly string[],
  cloned: { worker: BotWorkWorker; report: LinkedWorkerState['report'] | undefined },
  chars: number
): KeptWorkerEntry {
  return {
    ...cloned,
    bodyOmitted: item.bodyOmitted,
    dispatchId: item.latestId,
    resourceId: item.resource?.id ?? null,
    notedBy: [...new Set([...chain, item.worker.dispatchId])],
    print: 0,
    reason: item.reason,
    checkedAt: '',
    chars
  }
}

/** Prepare a bounded slice of untouched finished workers for deferred caching in `keepLater`. */
export function prepareKeepSlice(
  db: OrchestrationDb,
  pendingItems: Map<string, PendingFinished>,
  hasWriteSince: (ids: readonly string[], sinceSeq: number) => boolean,
  alreadyKept: (entry: PendingFinished) => boolean,
  getKeptChars: () => number,
  limits: { sliceSize: number; maxWorkerChars: number; maxReportChars: number }
): [string, KeptWorkerEntry, number][] {
  const slice: [string, KeptWorkerEntry, number][] = []
  let sliceChars = 0
  for (const entry of firstOf(pendingItems.values(), limits.sliceSize)) {
    const { item, readStartSeq } = entry
    pendingItems.delete(item.ref)
    if (hasWriteSince(finishedDispatchIds(item), readStartSeq)) {
      continue
    }
    const chain = alreadyKept(entry) ? null : plainChain(db, item)
    if (
      !chain ||
      hasWriteSince(chain, readStartSeq) ||
      JSON.stringify(item.worker).length > limits.maxWorkerChars
    ) {
      continue
    }
    const fits = getKeptChars() + sliceChars + reportLength(item.report) <= limits.maxReportChars
    const chars = fits ? reportLength(item.report) : 0
    sliceChars += chars
    slice.push([
      item.ref,
      buildKeptWorkerEntry(
        item,
        chain,
        structuredClone({ worker: item.worker, report: fits ? item.report : undefined }),
        chars
      ),
      readStartSeq
    ])
  }
  return slice
}
