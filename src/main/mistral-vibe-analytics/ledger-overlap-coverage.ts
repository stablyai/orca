import type { MistralVibeUsageParsedEvent } from './types'
import type { VibeReconciliationRow } from './ledger-baseline'

type Counts = NonNullable<MistralVibeUsageParsedEvent['previousCounts']>
const metrics = ['inputTokens', 'outputTokens', 'cachedInputTokens'] as const
const empty = (): Counts => ({ inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 })
type Coverage = { counts: Counts; full: boolean; left?: Coverage; right?: Coverage }
type Range = { group: string; start: number; end: number }

/** Only overlapping turns need range unions; ordinary ledger chains retain scalar accounting. */
export function createVibeOverlapCoverage(
  rows: VibeReconciliationRow[],
  observed: ReadonlyMap<string, Counts>
) {
  const groups = new Map<string, { metric: keyof Counts; points: Set<number> }>()
  const ranges = new Map<string, Range[]>()
  for (const row of rows) {
    const original = observed.get(row.eventKey)
    if (!original) {
      continue
    }
    const entries: Range[] = []
    for (const metric of metrics) {
      if (!original[metric] || (metric === 'cachedInputTokens' && !row.cachedPriorKnown)) {
        continue
      }
      const key = JSON.stringify([row.turnId, metric])
      const group = groups.get(key) ?? { metric, points: new Set<number>() }
      const start = row.previousCounts[metric]
      const end = start + original[metric]
      group.points.add(start).add(end)
      groups.set(key, group)
      entries.push({ group: key, start, end })
    }
    ranges.set(row.eventKey, entries)
  }
  const positions = new Map<string, Map<number, number>>()
  const sums = { inputTokens: [0], outputTokens: [0], cachedInputTokens: [0] }
  let length = 0
  for (const [key, group] of groups) {
    const points = [...group.points].sort((a, b) => a - b)
    positions.set(key, new Map(points.map((point, index) => [point, length + index])))
    for (let index = 1; index < points.length; index++) {
      for (const metric of metrics) {
        sums[metric].push(
          sums[metric][length] + (metric === group.metric ? points[index] - points[index - 1] : 0)
        )
      }
      length++
    }
  }
  const fold = (node: Coverage) => {
    for (const metric of metrics) {
      node.counts[metric] = (node.left?.counts[metric] ?? 0) + (node.right?.counts[metric] ?? 0)
    }
    node.full = !!node.left?.full && !!node.right?.full
    return node
  }
  const add = (
    node: Coverage | undefined,
    low: number,
    high: number,
    start: number,
    end: number
  ): Coverage | undefined => {
    if (start >= high || end <= low || low === high || node?.full) {
      return node
    }
    node ??= { counts: empty(), full: false }
    if (start <= low && end >= high) {
      for (const metric of metrics) {
        node.counts[metric] = sums[metric][high] - sums[metric][low]
      }
      node.full = true
      node.left = node.right = undefined
      return node
    }
    const mid = Math.floor((low + high) / 2)
    node.left = add(node.left, low, mid, start, end)
    node.right = add(node.right, mid, high, start, end)
    return fold(node)
  }
  // Consumed child trees can be merged in place after their baseline has been evaluated.
  const merge = (a: Coverage | undefined, b: Coverage | undefined): Coverage | undefined => {
    if (!a || b?.full) {
      return b
    }
    if (!b || a.full) {
      return a
    }
    a.left = merge(a.left, b.left)
    a.right = merge(a.right, b.right)
    return fold(a)
  }
  return {
    merge,
    forRow(key: string) {
      let node: Coverage | undefined
      for (const range of ranges.get(key) ?? []) {
        const axis = positions.get(range.group)!
        node = add(node, 0, length, axis.get(range.start)!, axis.get(range.end)!)
      }
      return node
    }
  }
}
