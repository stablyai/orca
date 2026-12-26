import { vibeUsageHash } from './live-usage-index'
import { createVibeOverlapCoverage } from './ledger-overlap-coverage'
import type { MistralVibeUsageParsedEvent } from './types'

export type VibeReconciliationRow = MistralVibeUsageParsedEvent & {
  previousCounts: NonNullable<MistralVibeUsageParsedEvent['previousCounts']>
  cachedPriorKnown: boolean
}
const metrics = ['inputTokens', 'outputTokens', 'cachedInputTokens'] as const
const empty = () => ({ inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 })

/** Lower bound on spending outside the ledger, including across counter resets. */
export function reconcileVibeProjection(
  projection: MistralVibeUsageParsedEvent,
  rows: VibeReconciliationRow[],
  observed: ReadonlyMap<string, VibeReconciliationRow['previousCounts']> = new Map()
): void {
  const total = empty()
  const baseline = empty()
  const coverage = observed.size ? createVibeOverlapCoverage(rows, observed) : undefined
  const nodes = rows.map((row) => ({
    row,
    successors: 0,
    later: empty(),
    covered: coverage?.forRow(row.eventKey)
  }))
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
      const own =
        observed.has(row.eventKey) && (key !== 'cachedInputTokens' || row.cachedPriorKnown)
          ? 0
          : row[key]
      const possiblyEarlier = Math.max(
        0,
        total[key] - own - later[key] - (node.covered?.counts[key] ?? 0)
      )
      baseline[key] = Math.max(baseline[key], row.previousCounts[key] - possiblyEarlier)
      if (predecessor) {
        predecessor.later[key] += own + later[key]
      }
    }
    if (predecessor) {
      predecessor.covered = coverage?.merge(predecessor.covered, node.covered)
      if (--predecessor.successors === 0) {
        leaves.push(predecessor)
      }
    }
  }
  for (const key of metrics) {
    projection[key] = Math.max(baseline[key], projection[key] - total[key])
  }
}
