import type {
  HostedMergeQueueDeparture,
  HostedMergeQueueEntry,
  HostedMergeQueueReadResult,
  HostedMergeQueueSnapshot
} from '../../../shared/source-control/merge-queue/hosted-merge-queue-types'

export type DepartureClassification =
  | { prNumber: number; kind: 'merged' | 'removed'; reason: string | null }
  | { prNumber: number; kind: 'unknown' }

/** Your entries that were queued (or awaiting classification) and are no longer in the queue. */
export function findDepartedMine(
  prev: HostedMergeQueueEntry[],
  next: HostedMergeQueueEntry[],
  pending: HostedMergeQueueEntry[]
): HostedMergeQueueEntry[] {
  const stillQueued = new Set(next.map((entry) => entry.prNumber))
  const departed = new Map<number, HostedMergeQueueEntry>()
  for (const entry of [...prev, ...pending]) {
    if (entry.mine && !stillQueued.has(entry.prNumber) && !departed.has(entry.prNumber)) {
      departed.set(entry.prNumber, entry)
    }
  }
  return [...departed.values()]
}

export function applyDepartures(args: {
  departures: HostedMergeQueueDeparture[]
  departed: HostedMergeQueueEntry[]
  classified: DepartureClassification[]
  next: HostedMergeQueueEntry[]
  now: number
}): { departures: HostedMergeQueueDeparture[]; pending: HostedMergeQueueEntry[] } {
  const requeued = new Set(args.next.map((entry) => entry.prNumber))
  const departures = args.departures.filter((departure) => !requeued.has(departure.prNumber))
  const recorded = new Set(departures.map((departure) => departure.prNumber))
  const byNumber = new Map(args.classified.map((item) => [item.prNumber, item]))
  const pending: HostedMergeQueueEntry[] = []
  for (const entry of args.departed) {
    const classification = byNumber.get(entry.prNumber)
    // Why: an unconfirmed exit stays pending so a merge is never shown as a removal.
    if (!classification || classification.kind === 'unknown') {
      pending.push(entry)
      continue
    }
    if (recorded.has(entry.prNumber)) {
      continue
    }
    recorded.add(entry.prNumber)
    departures.push({
      prNumber: entry.prNumber,
      title: entry.title,
      url: entry.url,
      kind: classification.kind,
      reason: classification.reason,
      observedAt: args.now
    })
  }
  return { departures, pending }
}

export function staleOrError(last: HostedMergeQueueSnapshot | null): HostedMergeQueueReadResult {
  return last ? { status: 'ok', snapshot: { ...last, stale: true } } : { status: 'error' }
}
