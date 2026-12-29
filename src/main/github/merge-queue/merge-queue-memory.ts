import type {
  HostedMergeQueueDeparture,
  HostedMergeQueueEntry,
  HostedMergeQueueSnapshot
} from '../../../shared/source-control/merge-queue/hosted-merge-queue-types'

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
