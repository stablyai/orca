import { afterEach, describe, expect, it } from 'vitest'
import { useAppStore } from '@/store/index'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { isWorktreeRemovalPendingOrFailed } from '@/components/sidebar/workspace-actions/deletion/worktree-delete-state-host-match'
import { shouldSeedDefaultSurface } from './automatic-default-surface'
import { ensureWorktreeHasInitialTerminal } from './worktree-initial-terminal-seeding'
import { createMockStore } from '../worktree-activation.test-fixture'

const REPO_ID = 'repo-1'
const WT_ID = `${REPO_ID}::C:/worktrees/feature-1`

const initialWorktreesByRepo = useAppStore.getState().worktreesByRepo
const initialDeleteStateByWorktreeId = useAppStore.getState().deleteStateByWorktreeId

afterEach(() => {
  useAppStore.setState({
    worktreesByRepo: initialWorktreesByRepo,
    deleteStateByWorktreeId: initialDeleteStateByWorktreeId
  })
})

describe('worktree deletion skips automatic terminal creation (#64010)', () => {
  it('detects deleting, host removing, and failed removal states while allowing queued and active rows', () => {
    const activeWt = makeWorktree({ id: WT_ID, repoId: REPO_ID })
    useAppStore.setState({
      worktreesByRepo: { [REPO_ID]: [activeWt] },
      deleteStateByWorktreeId: {}
    })
    expect(isWorktreeRemovalPendingOrFailed(useAppStore.getState(), WT_ID)).toBe(false)

    useAppStore.setState({
      deleteStateByWorktreeId: {
        [WT_ID]: {
          isDeleting: true,
          phase: 'queued',
          error: null,
          canForceDelete: false,
          forceDeleteReason: null
        }
      }
    })
    expect(isWorktreeRemovalPendingOrFailed(useAppStore.getState(), WT_ID)).toBe(false)

    useAppStore.setState({
      deleteStateByWorktreeId: {
        [WT_ID]: {
          isDeleting: true,
          phase: 'deleting',
          error: null,
          canForceDelete: false,
          forceDeleteReason: null
        }
      }
    })
    expect(isWorktreeRemovalPendingOrFailed(useAppStore.getState(), WT_ID)).toBe(true)

    useAppStore.setState({
      deleteStateByWorktreeId: {
        [WT_ID]: {
          isDeleting: false,
          error: 'EBUSY: resource busy or locked',
          canForceDelete: false,
          forceDeleteReason: null
        }
      }
    })
    expect(isWorktreeRemovalPendingOrFailed(useAppStore.getState(), WT_ID)).toBe(true)

    useAppStore.setState({
      deleteStateByWorktreeId: {
        [WT_ID]: {
          isDeleting: false,
          error: 'Worktree has uncommitted changes',
          canForceDelete: true,
          forceDeleteReason: 'dirty'
        }
      }
    })
    expect(isWorktreeRemovalPendingOrFailed(useAppStore.getState(), WT_ID)).toBe(false)

    useAppStore.setState({
      deleteStateByWorktreeId: {
        [WT_ID]: {
          isDeleting: false,
          error: 'Archive hook failed',
          canForceDelete: false,
          forceDeleteReason: null,
          canWaiveArchiveHook: true
        }
      }
    })
    expect(isWorktreeRemovalPendingOrFailed(useAppStore.getState(), WT_ID)).toBe(false)

    useAppStore.setState({
      worktreesByRepo: { [REPO_ID]: [{ ...activeWt, removing: true }] },
      deleteStateByWorktreeId: {}
    })
    expect(isWorktreeRemovalPendingOrFailed(useAppStore.getState(), WT_ID)).toBe(true)

    useAppStore.setState({
      worktreesByRepo: { [REPO_ID]: [{ ...activeWt, removalError: 'open in another program' }] },
      deleteStateByWorktreeId: {}
    })
    expect(isWorktreeRemovalPendingOrFailed(useAppStore.getState(), WT_ID)).toBe(true)
  })

  it('skips shouldSeedDefaultSurface during deletion and after failed removal, while seeding active worktrees', () => {
    const activeWt = makeWorktree({ id: WT_ID, repoId: REPO_ID })
    useAppStore.setState({
      worktreesByRepo: { [REPO_ID]: [activeWt] },
      deleteStateByWorktreeId: {}
    })
    expect(shouldSeedDefaultSurface(WT_ID, 0, false)).toBe(true)

    useAppStore.setState({
      deleteStateByWorktreeId: {
        [WT_ID]: {
          isDeleting: true,
          phase: 'deleting',
          error: null,
          canForceDelete: false,
          forceDeleteReason: null
        }
      }
    })
    expect(shouldSeedDefaultSurface(WT_ID, 0, false)).toBe(false)

    useAppStore.setState({
      worktreesByRepo: { [REPO_ID]: [{ ...activeWt, removalError: 'open in another program' }] },
      deleteStateByWorktreeId: {}
    })
    expect(shouldSeedDefaultSurface(WT_ID, 0, false)).toBe(false)
  })

  it('skips ensureWorktreeHasInitialTerminal when worktree removal is pending or failed', () => {
    const activeWt = makeWorktree({ id: WT_ID, repoId: REPO_ID })
    useAppStore.setState({
      worktreesByRepo: { [REPO_ID]: [activeWt] },
      deleteStateByWorktreeId: {
        [WT_ID]: {
          isDeleting: true,
          phase: 'deleting',
          error: null,
          canForceDelete: false,
          forceDeleteReason: null
        }
      }
    })
    const deletingStore = createMockStore()
    expect(ensureWorktreeHasInitialTerminal(deletingStore, WT_ID)).toBeNull()
    expect(deletingStore.createTab).not.toHaveBeenCalled()

    useAppStore.setState({
      worktreesByRepo: { [REPO_ID]: [{ ...activeWt, removalError: 'open in another program' }] },
      deleteStateByWorktreeId: {}
    })
    const failedStore = createMockStore()
    expect(ensureWorktreeHasInitialTerminal(failedStore, WT_ID)).toBeNull()
    expect(failedStore.createTab).not.toHaveBeenCalled()

    useAppStore.setState({
      worktreesByRepo: { [REPO_ID]: [activeWt] },
      deleteStateByWorktreeId: {}
    })
    const activeStore = createMockStore()
    expect(ensureWorktreeHasInitialTerminal(activeStore, WT_ID)).toBe('tab-1')
    expect(activeStore.createTab).toHaveBeenCalledTimes(1)
  })
})
