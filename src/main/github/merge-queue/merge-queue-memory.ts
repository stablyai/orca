import type {
  HostedMergeQueueDeparture,
  HostedMergeQueueEntry,
  HostedMergeQueueSnapshot
} from '#shared/source-control/merge-queue/hosted-merge-queue-types'

export type MergeQueueMemory = {
  branch: string | null
  entries: HostedMergeQueueEntry[]
  pending: HostedMergeQueueEntry[]
  departures: HostedMergeQueueDeparture[]
  last: HostedMergeQueueSnapshot | null
}

// In-memory only: departures and dismissals do not survive an app restart.
const memory = new Map<string, MergeQueueMemory>()

export function getMergeQueueMemory(repoId: string): MergeQueueMemory | undefined {
  return memory.get(repoId)
}

export function setMergeQueueMemory(repoId: string, value: MergeQueueMemory): void {
  memory.set(repoId, value)
}

/** Saves a finished read, keeping dismissals made while it was in flight. */
export function commitMergeQueueRead(
  repoId: string,
  startedFrom: MergeQueueMemory | undefined,
  value: MergeQueueMemory
): MergeQueueMemory {
  const current = memory.get(repoId)
  const kept = new Set(current?.departures.map((departure) => departure.prNumber))
  const dismissed = new Set(
    (startedFrom?.departures ?? [])
      .filter((departure) => !kept.has(departure.prNumber))
      .map((departure) => departure.prNumber)
  )
  const departures = value.departures.filter((departure) => !dismissed.has(departure.prNumber))
  const committed = {
    ...value,
    departures,
    last: value.last ? { ...value.last, departures } : null
  }
  memory.set(repoId, committed)
  return committed
}

export function dismissMergeQueueDepartures(repoId: string, prNumbers: number[]): void {
  const current = memory.get(repoId)
  if (!current) {
    return
  }
  const dismissed = new Set(prNumbers)
  const departures = current.departures.filter((departure) => !dismissed.has(departure.prNumber))
  memory.set(repoId, {
    ...current,
    departures,
    last: current.last ? { ...current.last, departures } : null
  })
}
