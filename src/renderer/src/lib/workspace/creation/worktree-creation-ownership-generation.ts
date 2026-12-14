import { useAppStore } from '@/store/index'
import { worktreeIdsEqual } from '../../../../../shared/worktree/id'
import type { AppState } from '@/store/types'
import { selectWorktreeCreationSurfaceShown } from './worktree-creation-surface'

const CREATION_SURFACE_KEYS = [
  'activeView',
  'activePendingCreationId',
  'pendingWorktreeCreations'
] as const

type CreationSurfaceSlice = Partial<
  Pick<AppState, 'activeView' | 'activePendingCreationId' | 'pendingWorktreeCreations'>
>

let generation = 0
let lastVisibleCreationId: string | null = null
let subscribedStore: typeof useAppStore | null = null

function visibleCreationIdOf(state: CreationSurfaceSlice | undefined): string | null {
  if (!state?.activePendingCreationId || !state.pendingWorktreeCreations || !state.activeView) {
    return null
  }
  return selectWorktreeCreationSurfaceShown({
    activeView: state.activeView,
    activePendingCreationId: state.activePendingCreationId,
    pendingWorktreeCreations: state.pendingWorktreeCreations
  })
    ? state.activePendingCreationId
    : null
}

function syncWorktreeCreationGeneration(): void {
  if (typeof useAppStore.getState !== 'function') {
    return
  }
  const nextVisibleId = visibleCreationIdOf(useAppStore.getState())
  if (nextVisibleId !== null && nextVisibleId !== lastVisibleCreationId) {
    generation += 1
  }
  lastVisibleCreationId = nextVisibleId
}

function ensureCreationGenerationTracking(): void {
  if (subscribedStore === useAppStore) {
    return
  }
  subscribedStore = useAppStore
  lastVisibleCreationId =
    typeof useAppStore.getState === 'function' ? visibleCreationIdOf(useAppStore.getState()) : null
  if (typeof useAppStore.subscribeKeys === 'function') {
    useAppStore.subscribeKeys(CREATION_SURFACE_KEYS, syncWorktreeCreationGeneration)
  } else if (typeof useAppStore.subscribe === 'function') {
    useAppStore.subscribe(syncWorktreeCreationGeneration)
  }
}

/** Captures the current creation-ownership generation, or null if creation is already visible. */
export function captureWorktreeCreationGeneration(): number | null {
  ensureCreationGenerationTracking()
  syncWorktreeCreationGeneration()
  return lastVisibleCreationId !== null ? null : generation
}

export function currentWorktreeCreationGeneration(): number {
  ensureCreationGenerationTracking()
  syncWorktreeCreationGeneration()
  return generation
}

export function isWorktreeCreationGenerationCurrent(captured: number): boolean {
  return currentWorktreeCreationGeneration() === captured
}

/** Rebases only when synchronous target activation itself revealed that target's creating entry. */
export function rebaseWorktreeCreationGenerationAfterActivation(
  beforeGeneration: number,
  targetWorktreeId: string,
  isCurrentRequest: () => boolean
): number | null {
  const afterGeneration = currentWorktreeCreationGeneration()
  if (afterGeneration === beforeGeneration) {
    return isCurrentRequest() ? beforeGeneration : null
  }
  if (afterGeneration !== beforeGeneration + 1 || !isCurrentRequest()) {
    return null
  }
  if (typeof useAppStore.getState !== 'function') {
    return null
  }
  const state = useAppStore.getState()
  const activeId = visibleCreationIdOf(state)
  const entry = activeId ? state.pendingWorktreeCreations?.[activeId] : undefined
  return entry?.status === 'creating' &&
    entry.worktreeId !== undefined &&
    worktreeIdsEqual(entry.worktreeId, targetWorktreeId)
    ? afterGeneration
    : null
}
