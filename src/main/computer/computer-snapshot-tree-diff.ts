import type { ComputerSnapshotResult } from '#shared/computer/computer-use-runtime-types'
import {
  joinComputerTreeText,
  parseComputerTreeText,
  type ComputerTreeElement
} from '#shared/computer/computer-use-tree-text'

const MAX_BASELINES = 32
// Matches the provider snapshot caches: older element indexes are refused by actions anyway.
const MAX_BASELINE_AGE_MS = 2 * 60 * 1000
// A diff that rewrites most of the tree is harder to read than the tree itself.
const MAX_DIFF_TO_FULL_RATIO = 0.5

type ComputerTreeDiff = { text: string; changed: number; added: number; removed: number }

function sameLines(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) {
    return false
  }
  for (let i = 0; i < left.length; i += 1) {
    if (left[i] !== right[i]) {
      return false
    }
  }
  return true
}

// Added or moved controls need the full tree so omitted lines cannot hide their location.
export function diffComputerTreeText(previous: string, next: string): ComputerTreeDiff | null {
  const before = parseComputerTreeText(previous)
  const after = parseComputerTreeText(next)
  const beforeElements = before.elements
  const afterElements = after.elements
  if (beforeElements.length === 0 || afterElements.length === 0) {
    return null
  }
  const beforeParents = elementParents(beforeElements)
  const afterParents = elementParents(afterElements)
  const afterIndexes = new Set<number>()
  for (let i = 0; i < afterElements.length; i += 1) {
    afterIndexes.add(afterElements[i].index)
  }
  const removedIndexes: number[] = []
  const body: string[] = []
  let changed = 0
  let beforePos = 0
  for (let position = 0; position < afterElements.length; position += 1) {
    const element = afterElements[position]
    let old: ComputerTreeElement | undefined
    while (beforePos < beforeElements.length) {
      const candidate = beforeElements[beforePos++]
      if (afterIndexes.has(candidate.index)) {
        old = candidate
        break
      }
      removedIndexes.push(candidate.index)
    }
    if (
      !old ||
      old.index !== element.index ||
      old.depth !== element.depth ||
      beforeParents.get(element.index) !== afterParents.get(element.index)
    ) {
      return null
    }
    if (!sameLines(old.lines, element.lines)) {
      changed += 1
      for (let i = 0; i < element.lines.length; i += 1) {
        body.push(`~ ${element.lines[i]}`)
      }
    }
  }
  while (beforePos < beforeElements.length) {
    const candidate = beforeElements[beforePos++]
    if (!afterIndexes.has(candidate.index)) {
      removedIndexes.push(candidate.index)
    }
  }
  const removed = removedIndexes.length
  if (removed > 0) {
    body.push(`- ${formatIndexRanges(removedIndexes)}`)
  }
  if (body.length === 0) {
    return {
      changed,
      added: 0,
      removed,
      text: joinComputerTreeText(
        after.header,
        ['No change in the accessibility tree since the previous snapshot.'],
        after.footer
      )
    }
  }
  const text = joinComputerTreeText(
    after.header,
    [
      'Changes since the previous snapshot (~ changed, - removed). Unchanged elements are omitted and keep their indexes.',
      ...body
    ],
    after.footer
  )
  return text.length > next.length * MAX_DIFF_TO_FULL_RATIO
    ? null
    : { changed, added: 0, removed, text }
}

function elementParents(elements: ComputerTreeElement[]): Map<number, number | undefined> {
  const parents = new Map<number, number | undefined>()
  const path: number[] = []
  for (const element of elements) {
    path.length = Math.min(path.length, element.depth)
    parents.set(element.index, path.at(-1))
    path[element.depth] = element.index
  }
  return parents
}

function matchesSubtree(fullText: string, subtreeText: string, rootIndex: number): boolean {
  const { elements } = parseComputerTreeText(fullText)
  const start = elements.findIndex((element) => element.index === rootIndex)
  if (start === -1) {
    return false
  }
  const { depth } = elements[start]
  const end = elements.findIndex((element, position) => position > start && element.depth <= depth)
  const indent = '\t'.repeat(depth)
  const expected = elements
    .slice(start, end === -1 ? undefined : end)
    .flatMap((element) => element.lines)
    .map((line) => (line.startsWith(indent) ? line.slice(depth) : line))
  const shown = parseComputerTreeText(subtreeText).elements.flatMap((element) => element.lines)
  return shown.join('\n') === expected.join('\n')
}

function formatIndexRanges(indexes: number[]): string {
  const sorted = indexes.slice().sort((a, b) => a - b)
  const ranges: string[] = []
  let start = sorted[0]
  let end = start
  for (let i = 1; i < sorted.length; i += 1) {
    const index = sorted[i]
    if (index === end + 1) {
      end = index
      continue
    }
    ranges.push(start === end ? String(start) : `${start}-${end}`)
    start = index
    end = index
  }
  ranges.push(start === end ? String(start) : `${start}-${end}`)
  return ranges.join(', ')
}

type Baseline = {
  windowKey: string
  snapshotId: string
  treeText: string
  createdAtMs: number
}

// Remembers the last full tree returned per snapshot namespace and app process.
export class ComputerTreeBaselines {
  private readonly entries = new Map<string, Baseline>()

  apply<T extends ComputerSnapshotResult>(params: Record<string, unknown>, result: T): T {
    const { snapshot } = result
    const key = baselineKey(params, snapshot.app.pid)
    const windowKey = snapshotWindowKey(snapshot.window)
    this.prune()
    const previous = this.entries.get(key)
    if (snapshot.rootElementIndex !== undefined) {
      // A later diff may omit only text that matches what this subtree read just showed.
      if (
        previous &&
        (previous.windowKey !== windowKey ||
          !matchesSubtree(previous.treeText, snapshot.treeText, snapshot.rootElementIndex))
      ) {
        this.entries.delete(key)
      }
      return result
    }
    this.entries.delete(key)
    this.entries.set(key, {
      windowKey,
      snapshotId: snapshot.id,
      treeText: snapshot.treeText,
      createdAtMs: Date.now()
    })
    if (params.treeDiff !== true || !previous || previous.windowKey !== windowKey) {
      return result
    }
    const diff = diffComputerTreeText(previous.treeText, snapshot.treeText)
    if (!diff) {
      return result
    }
    const { text, ...summary } = diff
    return {
      ...result,
      snapshot: {
        ...snapshot,
        treeText: text,
        treeDiff: { baseSnapshotId: previous.snapshotId, ...summary }
      }
    }
  }

  private prune(): void {
    const cutoff = Date.now() - MAX_BASELINE_AGE_MS
    for (const [key, entry] of this.entries) {
      if (this.entries.size > MAX_BASELINES || entry.createdAtMs < cutoff) {
        this.entries.delete(key)
      }
    }
  }
}

function baselineKey(params: Record<string, unknown>, pid: number): string {
  const namespace =
    typeof params.session === 'string' && params.session
      ? `session:${params.session}`
      : typeof params.worktree === 'string' && params.worktree
        ? `worktree:${params.worktree}`
        : 'default'
  return `${namespace}\u0000${pid}`
}

function snapshotWindowKey(window: ComputerSnapshotResult['snapshot']['window']): string {
  if (window.id !== null && window.id !== undefined) {
    return `id:${window.id}`
  }
  return window.index !== null && window.index !== undefined ? `index:${window.index}` : 'window'
}
