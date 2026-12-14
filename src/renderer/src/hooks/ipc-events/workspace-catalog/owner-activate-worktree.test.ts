// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { applyOwnerActivateWorktree } from './owner-activate-worktree'
import { createWorktreeEventRuntime } from './worktree-event-runtime'

const REPO_ID = 'repo-1'
const LOCAL_WORKTREE_ID = `${REPO_ID}::/tmp/local-wt`
const REMOTE_ENV_ID = 'remote-env-1'

const replyActivateWorktree = vi.fn()
const unsubs: (() => void)[] = []

function createRuntime() {
  return createWorktreeEventRuntime(unsubs, () =>
    Boolean(useAppStore.getState().settings?.activeRuntimeEnvironmentId?.trim())
  )
}

beforeEach(() => {
  replyActivateWorktree.mockReset()
  useAppStore.setState(useAppStore.getInitialState(), true)
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: {
      ui: {
        replyActivateWorktree
      }
    }
  })
})

afterEach(() => {
  while (unsubs.length > 0) {
    unsubs.pop()?.()
  }
})

describe('applyOwnerActivateWorktree runtime environment guard', () => {
  it('activates an explicit local-host worktree even while a remote runtime environment is selected', async () => {
    const fetchWorktrees = vi.fn(async () => {})
    const initial = useAppStore.getState()
    useAppStore.setState({
      settings: {
        ...(initial.settings ?? ({} as NonNullable<AppState['settings']>)),
        activeRuntimeEnvironmentId: REMOTE_ENV_ID
      },
      worktreesByRepo: {
        [REPO_ID]: [
          makeWorktree({
            id: LOCAL_WORKTREE_ID,
            repoId: REPO_ID,
            hostId: 'local'
          })
        ]
      },
      fetchWorktrees: fetchWorktrees as unknown as AppState['fetchWorktrees']
    })

    applyOwnerActivateWorktree(
      {
        requestId: 'req-local-open',
        repoId: REPO_ID,
        worktreeId: LOCAL_WORKTREE_ID,
        executionHostId: 'local'
      },
      createRuntime()
    )

    await vi.waitFor(() => {
      expect(replyActivateWorktree).toHaveBeenCalledWith({
        requestId: 'req-local-open',
        result: { ok: true }
      })
    })
    expect(fetchWorktrees).toHaveBeenCalledWith(REPO_ID, { executionHostId: 'local' })
    expect(useAppStore.getState().activeWorktreeId).toBe(LOCAL_WORKTREE_ID)
    expect(useAppStore.getState().activeWorkspaceExecutionHostId).toBe('local')
  })

  it('still blocks unscoped local CLI activations while a remote runtime environment is selected', async () => {
    const fetchWorktrees = vi.fn(async () => {})
    const initial = useAppStore.getState()
    useAppStore.setState({
      settings: {
        ...(initial.settings ?? ({} as NonNullable<AppState['settings']>)),
        activeRuntimeEnvironmentId: REMOTE_ENV_ID
      },
      worktreesByRepo: {
        [REPO_ID]: [
          makeWorktree({
            id: LOCAL_WORKTREE_ID,
            repoId: REPO_ID,
            hostId: 'local'
          })
        ]
      },
      fetchWorktrees: fetchWorktrees as unknown as AppState['fetchWorktrees']
    })

    applyOwnerActivateWorktree(
      {
        requestId: 'req-unscoped-cli',
        repoId: REPO_ID,
        worktreeId: LOCAL_WORKTREE_ID
      },
      createRuntime()
    )

    await vi.waitFor(() => {
      expect(replyActivateWorktree).toHaveBeenCalledWith({
        requestId: 'req-unscoped-cli',
        result: { ok: false, reason: 'unavailable' }
      })
    })
    expect(fetchWorktrees).not.toHaveBeenCalled()
    expect(useAppStore.getState().activeWorktreeId).not.toBe(LOCAL_WORKTREE_ID)
  })
})
