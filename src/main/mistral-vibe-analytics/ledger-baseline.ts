import { vibeUsageHash } from './live-usage-index'
import type { MistralVibeUsageParsedEvent } from './types'

type Row = MistralVibeUsageParsedEvent & {
  previousCounts: NonNullable<MistralVibeUsageParsedEvent['previousCounts']>
}
const metrics = ['inputTokens', 'outputTokens', 'cachedInputTokens'] as const
const empty = () => ({ inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 })

/** Lower bound on spending outside the ledger, including across counter resets. */
export function reconcileVibeProjection(
  projection: MistralVibeUsageParsedEvent,
  rows: Row[]
): void {
  const total = empty()
  const baseline = empty()
  const nodes = rows.map((row) => ({ row, successors: 0, later: empty() }))
  const byHash = new Map(nodes.map((node) => [vibeUsageHash(node.row.eventKey), node]))
  for (const node of nodes) {
    const predecessor = byHash.get(node.row.previousEventHash ?? '')
    if (predecessor) {
      predecessor.successors++
    }
  }
  for (const key of metrics) {
    // The smallest feasible baseline when some rows (older ledgers or copies) have no order.
    for (const row of [...rows].sort((a, b) => a.previousCounts[key] - b.previousCounts[key])) {
      baseline[key] = Math.max(baseline[key], row.previousCounts[key] - total[key])
      total[key] += row[key]
    }
  }
  const leaves = nodes.filter((node) => node.successors === 0)
  for (const node of leaves) {
    const { row, later } = node
    const predecessor = byHash.get(row.previousEventHash ?? '')
    for (const key of metrics) {
      // Only this delta and proven descendants are excluded from possibly earlier spending.
      const possiblyEarlier = total[key] - row[key] - later[key]
      baseline[key] = Math.max(baseline[key], row.previousCounts[key] - possiblyEarlier)
      if (predecessor) {
        predecessor.later[key] += row[key] + later[key]
      }
    }
    if (predecessor && --predecessor.successors === 0) {
      leaves.push(predecessor)
    }
  }
  for (const key of metrics) {
    projection[key] = Math.max(baseline[key], projection[key] - total[key])
  }
}
