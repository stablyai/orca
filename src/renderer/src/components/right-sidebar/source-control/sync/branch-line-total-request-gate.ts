import { useAppStore } from '@/store/index'

// Share merge-base requests across status callers so totals do not blink; mounted-panel cleanup bounds this map to ~1 entry.
const branchLineTotalMergeBaseByWorktree = new Map<string, string>()
const statusSignalByWorktree = new Map<string, () => void>()
const requestedMergeBasesByWorktree = new Map<string, Set<string>>()
const pendingWorktrees = new Set<string>()

function requestedMergeBases(worktreeId: string): Set<string> {
  const existing = requestedMergeBasesByWorktree.get(worktreeId)
  if (existing) {
    return existing
  }
  const created = new Set<string>()
  requestedMergeBasesByWorktree.set(worktreeId, created)
  return created
}

function canSignalBranchLineTotalStatus(worktreeId: string, mergeBase: string): boolean {
  const state = useAppStore.getState()
  // Wait until the first status has named this worktree, so a huge result can skip the extra read.
  if (!Object.hasOwn(state.gitStatusByWorktree, worktreeId)) {
    return false
  }
  if (state.gitBranchLineTotalByWorktree[worktreeId]?.mergeBase === mergeBase) {
    return false
  }
  if (state.gitStatusHugeByWorktree[worktreeId]) {
    return false
  }
  return true
}

function flushBranchLineTotalStatus(worktreeId: string): void {
  const mergeBase = branchLineTotalMergeBaseByWorktree.get(worktreeId)
  if (!mergeBase || requestedMergeBases(worktreeId).has(mergeBase)) {
    pendingWorktrees.delete(worktreeId)
    return
  }
  if (!canSignalBranchLineTotalStatus(worktreeId, mergeBase)) {
    if (
      !Object.hasOwn(useAppStore.getState().gitStatusByWorktree, worktreeId) &&
      branchLineTotalMergeBaseByWorktree.has(worktreeId)
    ) {
      pendingWorktrees.add(worktreeId)
    } else {
      pendingWorktrees.delete(worktreeId)
    }
    return
  }
  const signal = statusSignalByWorktree.get(worktreeId)
  if (!signal) {
    pendingWorktrees.add(worktreeId)
    return
  }
  pendingWorktrees.delete(worktreeId)
  requestedMergeBases(worktreeId).add(mergeBase)
  signal()
}

/** `null` deletes the entry — that absence is the visibility gate (no merge base ⇒ no host cost). */
export function setBranchLineTotalMergeBase(worktreeId: string, mergeBase: string | null): void {
  if (!mergeBase) {
    branchLineTotalMergeBaseByWorktree.delete(worktreeId)
    pendingWorktrees.delete(worktreeId)
    return
  }
  branchLineTotalMergeBaseByWorktree.set(worktreeId, mergeBase)
}

export function getBranchLineTotalMergeBase(worktreeId: string): string | undefined {
  return branchLineTotalMergeBaseByWorktree.get(worktreeId)
}

/** The observer owns debounce and the 3s activity gap; the panel only asks it to signal. */
export function registerBranchLineTotalStatusSignal(
  worktreeId: string,
  signal: () => void
): () => void {
  statusSignalByWorktree.set(worktreeId, signal)
  if (pendingWorktrees.has(worktreeId)) {
    flushBranchLineTotalStatus(worktreeId)
  }
  return () => {
    if (statusSignalByWorktree.get(worktreeId) === signal) {
      statusSignalByWorktree.delete(worktreeId)
    }
  }
}

/** One extra observer status per merge base on this worktree, unless the total is already present or the repo is huge. */
export function requestBranchLineTotalStatus(worktreeId: string): void {
  flushBranchLineTotalStatus(worktreeId)
}
