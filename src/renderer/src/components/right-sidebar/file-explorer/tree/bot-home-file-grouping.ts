// Pure helpers for grouping and summarizing top-level bot home entries in the Files tab.
import { classifyBotHomeEntry, type BotHomeEntryRole } from '#shared/bots/temp-files/bot-temp-files'
import type { TreeNode } from '@/lib/files/explorer/file-explorer-types'
import type { FileExplorerRowProjection } from './file-explorer-row-projection'

const HOME_GROUP_RANK: Record<BotHomeEntryRole, number> = {
  home: 0,
  pinned: 0,
  other: 1
}

/** Places built-in bot home files and owner-pinned files above non-home/clutter entries while preserving sort order within each group. */
export function orderBotHomeTopLevelChildren(
  children: readonly TreeNode[],
  pinnedHomeFiles: readonly string[] | undefined
): TreeNode[] {
  const homeAndPinned: TreeNode[] = []
  const other: TreeNode[] = []
  for (const child of children) {
    const role = classifyBotHomeEntry(child.name, pinnedHomeFiles)
    if (HOME_GROUP_RANK[role] === 0) {
      homeAndPinned.push(child)
    } else {
      other.push(child)
    }
  }
  return other.length === 0 || homeAndPinned.length === 0
    ? [...children]
    : [...homeAndPinned, ...other]
}

/** Finds the first top-level "other" entry path after any home/pinned entry so the list draws one group divider. */
export function findFirstOtherBotHomePath(
  rowProjection: FileExplorerRowProjection,
  botHomePinnedFiles: readonly string[] | null
): string | null {
  if (botHomePinnedFiles === null) {
    return null
  }
  let sawHomeOrPinned = false
  const total = rowProjection.getVisibleCount()
  for (let i = 0; i < total; i += 1) {
    const candidate = rowProjection.getRowAtIndex(i)
    if (!candidate || candidate.depth !== 0) {
      continue
    }
    const role = classifyBotHomeEntry(candidate.name, botHomePinnedFiles)
    if (role === 'home' || role === 'pinned') {
      sawHomeOrPinned = true
    } else if (sawHomeOrPinned) {
      return candidate.path
    }
  }
  return null
}

export type BotHomeFilesSummary = {
  homeCount: number
  pinnedCount: number
  otherCount: number
}

export function summarizeBotHomeTopLevelEntries(
  children: readonly TreeNode[] | undefined,
  pinnedHomeFiles: readonly string[] | undefined
): BotHomeFilesSummary {
  let homeCount = 0
  let pinnedCount = 0
  let otherCount = 0
  if (!children) {
    return { homeCount, pinnedCount, otherCount }
  }
  for (const child of children) {
    const role = classifyBotHomeEntry(child.name, pinnedHomeFiles)
    if (role === 'home') {
      homeCount += 1
    } else if (role === 'pinned') {
      pinnedCount += 1
    } else {
      otherCount += 1
    }
  }
  return { homeCount, pinnedCount, otherCount }
}
