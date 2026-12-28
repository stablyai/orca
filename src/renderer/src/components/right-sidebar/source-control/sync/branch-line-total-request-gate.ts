import { useAppStore } from '@/store/index'

// Share merge-base requests across status callers so totals do not blink; mounted-panel cleanup bounds this map to ~1 entry.
const branchLineTotalMergeBaseByWorktree = new Map<string, string>()
const statusSignalByWorktree = new Map<string, () => void>()
const requestedMergeBaseByWorktree = new Map<string, string>()
const pendingSignalWorktrees = new Set<string>()

/** `null` deletes the entry — that absence is the visibility gate (no merge base ⇒ no host cost). */
export function setBranchLineTotalMergeBase(worktreeId: string, mergeBase: string | null): void {
  if (!mergeBase) {
    branchLineTotalMergeBaseByWorktree.delete(worktreeId)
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
  if (pendingSignalWorktrees.delete(worktreeId)) {
    signal()
  }
  return () => {
    if (statusSignalByWorktree.get(worktreeId) === signal) {
      statusSignalByWorktree.delete(worktreeId)
    }
  }
}

/** One extra observer status per new merge base on this worktree, unless the total is already present or the repo is huge. */
export function requestBranchLineTotalStatus(worktreeId: string): void {
  const mergeBase = branchLineTotalMergeBaseByWorktree.get(worktreeId)
  if (!mergeBase) {
    return
  }
  const state = useAppStore.getState()
  if (state.gitBranchLineTotalByWorktree[worktreeId]?.mergeBase === mergeBase) {
    return
  }
  if (state.gitStatusHugeByWorktree[worktreeId]) {
    return
  }
  if (requestedMergeBaseByWorktree.get(worktreeId) === mergeBase) {
    return
  }
  requestedMergeBaseByWorktree.set(worktreeId, mergeBase)
  const signal = statusSignalByWorktree.get(worktreeId)
  if (signal) {
    signal()
    return
  }
  pendingSignalWorktrees.add(worktreeId)
}
