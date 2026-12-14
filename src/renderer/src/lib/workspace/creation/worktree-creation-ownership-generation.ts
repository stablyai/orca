import { useAppStore } from '@/store/index'
import { worktreeIdsEqual } from '../../../../../shared/worktree/id'
import { selectWorktreeCreationSurfaceShown } from './worktree-creation-surface'

const CREATION_KEYS = ['activeView', 'activePendingCreationId', 'pendingWorktreeCreations'] as const

let generation = 0
let lastVisibleCreationId: string | null = null
let subscribed = false

function visibleCreationId(): string | null {
  const state = useAppStore.getState()
  return state?.activePendingCreationId &&
    state.pendingWorktreeCreations &&
    selectWorktreeCreationSurfaceShown(state)
    ? state.activePendingCreationId
    : null
}

function sync(): void {
  const next = visibleCreationId()
  if (next !== null && next !== lastVisibleCreationId) {
    generation += 1
  }
  lastVisibleCreationId = next
}

function ensureSubscribed(): void {
  if (subscribed) {
    return
  }
  subscribed = true
  lastVisibleCreationId = visibleCreationId()
  useAppStore.subscribeKeys?.(CREATION_KEYS, sync)
}

/** Captures the current creation generation, or null if creation is visible and not allowed. */
export function captureWorktreeCreationGeneration(allowWhileVisible = false): number | null {
  ensureSubscribed()
  return !allowWhileVisible && lastVisibleCreationId !== null ? null : generation
}

export function isWorktreeCreationGenerationCurrent(captured: number): boolean {
  ensureSubscribed()
  return generation === captured
}

/** Rebases only when synchronous target activation itself revealed that target's creating entry. */
export function rebaseWorktreeCreationGenerationAfterActivation(
  before: number,
  targetWorktreeId: string,
  isCurrentRequest: () => boolean
): number | null {
  ensureSubscribed()
  if (!isCurrentRequest()) {
    return null
  }
  if (generation === before) {
    return before
  }
  if (generation !== before + 1 || !lastVisibleCreationId) {
    return null
  }
  const entry = useAppStore.getState().pendingWorktreeCreations?.[lastVisibleCreationId]
  return entry?.status === 'creating' &&
    entry.worktreeId !== undefined &&
    worktreeIdsEqual(entry.worktreeId, targetWorktreeId)
    ? generation
    : null
}
