import { emptyChatAgents } from '../../worktree/row-presentation/worktree-host-row-identity'
import type {
  Section,
  WorkspaceListItem,
  Worktree,
  WorktreeRowView
} from '../../worktree/workspace-list/workspace-list-types'

/** When a workspace last changed, from the freshest stamp the host sent. */
export function workspaceActivityAt(row: Worktree): number | null {
  // Hosts send 0 for a folder workspace's missing activity stamp; keep looking for a real stamp.
  for (const at of [row.lastActivityAt, row.lastOutputAt, row.createdAt]) {
    if (typeof at === 'number' && at > 0) {
      return at
    }
  }
  return null
}

/** Newest activity below a parent; an older host's lineage loop ends the walk. */
export function latestDescendantActivityAt(
  parentKey: string,
  childrenByKey: ReadonlyMap<string, readonly Worktree[]>,
  keyOf: (row: Worktree) => string
): number | null {
  let latest: number | null = null
  // A Set visits keys added while it is iterated, each once.
  const parents = new Set([parentKey])
  for (const parent of parents) {
    for (const child of childrenByKey.get(parent) ?? []) {
      const at = workspaceActivityAt(child)
      if (at !== null && (latest === null || at > latest)) {
        latest = at
      }
      parents.add(keyOf(child))
    }
  }
  return latest
}

/** Untouched this long, a workspace folds under its project's "N more". */
export const INACTIVE_AFTER_MS = 48 * 60 * 60 * 1000

function isFoldableWorkspace(row: Worktree, view: WorktreeRowView): boolean {
  if (
    view.botFacts ||
    view.botWorkspace ||
    view.botChatLine ||
    view.botGroupFacts ||
    row.botHome === true ||
    row.botOwner
  ) {
    return false
  }
  return !(
    row.isActive ||
    row.isPinned ||
    row.unread ||
    row.liveTerminalCount > 0 ||
    (row.agents?.length ?? 0) > 0 ||
    (emptyChatAgents(row)?.length ?? 0) > 0
  )
}

/** Not open on the desktop, nothing running, nothing unread, not pinned, and quiet for two days. Bots never fold. */
export function isInactiveWorkspace(row: Worktree, view: WorktreeRowView, now: number): boolean {
  if (!isFoldableWorkspace(row, view)) {
    return false
  }
  const at = workspaceActivityAt(row)
  return at !== null && now - at > INACTIVE_AFTER_MS
}

/** End index (exclusive) of the lineage subtree starting at `start`. */
function subtreeEnd(items: readonly WorkspaceListItem[], start: number): number {
  let end = start + 1
  while (end < items.length && (items[end]!.view.lineageDepth ?? 0) > 0) {
    end += 1
  }
  return end
}

/** Sorted timestamps where any foldable subtree in a multi-workspace section crosses the inactivity cutoff. */
export function inactiveFoldThresholds(
  sections: readonly Section[],
  held?: (item: WorkspaceListItem) => boolean
): readonly number[] {
  const thresholds: number[] = []
  for (const section of sections) {
    const items = section.data
    let subtrees = 0
    const sectionThresholds: number[] = []
    let start = 0
    while (start < items.length) {
      const end = subtreeEnd(items, start)
      subtrees += 1
      let maxAt = -Infinity
      let foldable = true
      for (let i = start; i < end; i += 1) {
        const item = items[i]!
        if (held?.(item) || !isFoldableWorkspace(item.row, item.view)) {
          foldable = false
          break
        }
        const at = workspaceActivityAt(item.row)
        if (at === null) {
          foldable = false
          break
        }
        if (at > maxAt) {
          maxAt = at
        }
      }
      if (foldable) {
        sectionThresholds.push(maxAt + INACTIVE_AFTER_MS)
      }
      start = end
    }
    // A section with one subtree never folds its lone workspace.
    if (subtrees > 1) {
      thresholds.push(...sectionThresholds)
    }
  }
  if (thresholds.length <= 1) {
    return thresholds
  }
  thresholds.sort((a, b) => a - b)
  const unique: number[] = [thresholds[0]!]
  for (let i = 1; i < thresholds.length; i += 1) {
    if (thresholds[i]! !== unique.at(-1)) {
      unique.push(thresholds[i]!)
    }
  }
  return unique
}

/** Representative timestamp for `splitInactiveWorkspaces` that stays constant between threshold crossings. */
export function inactiveFoldCutoff(thresholds: readonly number[], now: number): number {
  if (thresholds.length === 0) {
    return -Infinity
  }
  let crossed = 0
  while (crossed < thresholds.length && now > thresholds[crossed]!) {
    crossed += 1
  }
  if (crossed === 0) {
    return -Infinity
  }
  if (crossed === thresholds.length) {
    return Infinity
  }
  const prev = thresholds[crossed - 1]!
  const next = thresholds[crossed]!
  return prev + (next - prev) / 2
}

/** The most recently active subtree, the first on a tie; a collapsed parent counts the children it hides. */
function latestSubtree(
  items: readonly WorkspaceListItem[],
  hiddenActivityAt?: (item: WorkspaceListItem) => number | null
): { start: number; end: number } {
  let latest = { start: 0, end: 0 }
  let latestAt = -Infinity
  let start = 0
  while (start < items.length) {
    const end = subtreeEnd(items, start)
    let at = -Infinity
    for (const item of items.slice(start, end)) {
      const hiddenAt = item.view.lineageCollapsed ? hiddenActivityAt?.(item) : null
      at = Math.max(at, workspaceActivityAt(item.row) ?? -Infinity, hiddenAt ?? -Infinity)
    }
    if (at > latestAt) {
      latestAt = at
      latest = { start, end }
    }
    start = end
  }
  return latest
}

/** Splits a section's rows by subtree: a parent folds with its children, and only when every one of them is inactive. */
export function splitInactiveWorkspaces(
  items: readonly WorkspaceListItem[],
  now: number,
  held?: (item: WorkspaceListItem) => boolean,
  hiddenActivityAt?: (item: WorkspaceListItem) => number | null
): { shown: WorkspaceListItem[]; folded: WorkspaceListItem[] } {
  const shown: WorkspaceListItem[] = []
  const folded: WorkspaceListItem[] = []
  let start = 0
  while (start < items.length) {
    const end = subtreeEnd(items, start)
    const tree = items.slice(start, end)
    const inactive = tree.every(
      (item) => !held?.(item) && isInactiveWorkspace(item.row, item.view, now)
    )
    ;(inactive ? folded : shown).push(...tree)
    start = end
  }
  // A project never folds away everything: its most recent workspace stays in view.
  if (shown.length === 0 && folded.length > 0) {
    const latest = latestSubtree(folded, hiddenActivityAt)
    shown.push(...folded.splice(latest.start, latest.end - latest.start))
  }
  return { shown, folded }
}

/** The last row under its parent, whose lineage line fades out. */
export function isLastLineageChild(items: readonly WorkspaceListItem[], index: number): boolean {
  const depth = items[index]?.view.lineageDepth ?? 0
  const next = items[index + 1]?.view.lineageDepth ?? 0
  return depth > 0 && next < depth
}
