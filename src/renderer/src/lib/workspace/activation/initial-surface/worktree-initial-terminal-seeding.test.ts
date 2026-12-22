import { afterEach, describe, expect, it } from 'vitest'
import { makeVisiblePendingWorktreeCreation } from '@/lib/workspace/creation/pending-worktree-creation.test-fixture'
import { useAppStore } from '@/store/index'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import {
  createMockStore,
  registerWorktreeActivationReset
} from '../worktree-activation.test-fixture'
import { ensureWorktreeHasInitialTerminal } from './worktree-initial-terminal-seeding'
import { shouldSeedDefaultSurface } from './automatic-default-surface'

const REPO_ID = 'repo-1'
const WORKTREE_ID = `${REPO_ID}::C:/work/feature`

describe('default surface for a failed-delete leftover', () => {
  registerWorktreeActivationReset()
  const { activeWorktreeId, activeWorkspaceExecutionHostId } = useAppStore.getState()
  afterEach(() => {
    useAppStore.setState({ activeWorktreeId, activeWorkspaceExecutionHostId })
  })

  it('does not seed a shell whose cwd would lock the folder awaiting a delete retry', () => {
    useAppStore.setState({
      activeWorktreeId: WORKTREE_ID,
      activeWorkspaceExecutionHostId: LOCAL_EXECUTION_HOST_ID,
      worktreesByRepo: {
        [REPO_ID]: [
          makeWorktree({
            id: WORKTREE_ID,
            repoId: REPO_ID,
            path: 'C:/work/feature',
            removalError: 'C:/work/feature is open in another program.'
          })
        ]
      }
    })
    const store = createMockStore()

    const tabId = ensureWorktreeHasInitialTerminal(
      store,
      WORKTREE_ID,
      undefined,
      undefined,
      undefined,
      undefined,
      { reseedEmptiedWorkspace: true }
    )

    expect(tabId).toBeNull()
    expect(shouldSeedDefaultSurface(WORKTREE_ID, 0)).toBe(false)
  })
})

it('defers the first terminal only for a checkout on the requested host', () => {
  const pending = makeVisiblePendingWorktreeCreation('checkout')
  const seed = (host: 'local' | 'runtime:other') => {
    const checkout = {
      ...pending,
      worktreeId: WORKTREE_ID,
      request: { ...pending.request, executionHostId: host }
    }
    const store = createMockStore({ repos: [], pendingWorktreeCreations: { checkout } })
    return ensureWorktreeHasInitialTerminal(
      store,
      WORKTREE_ID,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        executionHostId: LOCAL_EXECUTION_HOST_ID
      }
    )
  }
  expect(seed('local')).toBeNull()
  expect(seed('runtime:other')).not.toBeNull()
})
