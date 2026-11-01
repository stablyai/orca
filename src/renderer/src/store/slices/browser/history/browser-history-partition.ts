import type { BrowserHistoryEntry } from '../../../../../../shared/browser/workspaces/browser-workspace-types'

export function partitionAttribution(
  entry: BrowserHistoryEntry,
  partition: string | undefined
): Pick<BrowserHistoryEntry, 'partitions' | 'hasUnscopedVisits'> {
  if (!partition) {
    return { hasUnscopedVisits: true }
  }
  return {
    partitions: [...new Set([...(entry.partitions ?? []), partition])],
    // An entry recorded before attribution existed keeps counting as visited outside any partition.
    ...(!entry.partitions ? { hasUnscopedVisits: true } : {})
  }
}

// Removes one partition's visits; an entry stays while another partition or an unscoped visit saw it.
export function clearPartitionHistory(
  entries: BrowserHistoryEntry[],
  since: number,
  partition: string,
  markRemoved: (normalizedUrl: string) => void
): { kept: BrowserHistoryEntry[]; removed: BrowserHistoryEntry[] } {
  const removed = entries.filter(
    (entry) => entry.lastVisitedAt >= since && entry.partitions?.includes(partition)
  )
  const kept = entries.flatMap((entry) => {
    if (!removed.includes(entry)) {
      return [entry]
    }
    const partitions = entry.partitions?.filter((value) => value !== partition) ?? []
    if (partitions.length || entry.hasUnscopedVisits) {
      return [{ ...entry, partitions }]
    }
    markRemoved(entry.normalizedUrl)
    return []
  })
  return { kept, removed }
}
