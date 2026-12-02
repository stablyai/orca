// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import type { WorktreeDeleteState } from '@/store/slices/worktrees/teardown/worktree-delete-state-types'
import { getWorktreeDeleteStateKey } from '@/store/slices/worktrees/teardown/worktree-delete-state'
import { DeleteNestedWorktreesDialog } from './DeleteNestedWorktreesDialog'

const PARENT = { id: 'repo1::/repo1-parent', path: '/repo1-parent' }
const CHILD = { id: 'repo1::/repo1-parent/child', path: '/repo1-parent/child' }
const PLAN = [
  { path: CHILD.path, head: 'b', branch: 'refs/heads/child', isBare: false, isMainWorktree: false },
  {
    path: PARENT.path,
    head: 'a',
    branch: 'refs/heads/parent',
    isBare: false,
    isMainWorktree: false
  }
]

vi.mock('sonner', () => ({ toast: { info: vi.fn(), error: vi.fn(), warning: vi.fn() } }))
// Host preview is the transport; the plan lists the child before its parent.
vi.mock('@/store/slices/worktrees/teardown/preview-nested-worktree-removal', () => ({
  previewNestedWorktreeRemoval: async () => PLAN
}))

const finishedOwned: WorktreeDeleteState = {
  isDeleting: false,
  executionHostId: 'local',
  error: 'Refusing to remove worktree with running agent sessions',
  canForceDelete: true,
  forceDeleteReason: 'running-agent-session',
  sessionRefusal: true,
  attemptId: 9
}

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
})
afterEach(() => cleanup())

it.each([
  ['keeps a newer finished attempt’s row on a nested child', true],
  ['clears its own premark on a nested child', false]
])('the nested delete’s final clear %s', async (_name, newerAttempt) => {
  const childKey = () => getWorktreeDeleteStateKey(useAppStore.getState(), CHILD.id, 'local')
  let refreshed = false
  useAppStore.setState({
    worktreesByRepo: {
      repo1: [PARENT, CHILD].map((row) =>
        makeWorktree({ ...row, repoId: 'repo1', hostId: 'local' })
      )
    },
    fetchAllWorktrees: async () => {
      refreshed = true
      return []
    },
    // The parent's delete is the command body: meanwhile a newer child Delete finishes with a refusal.
    removeWorktree: async () => {
      expect(useAppStore.getState().deleteStateByWorktreeId[childKey()]).toMatchObject({
        isDeleting: true
      })
      if (newerAttempt) {
        useAppStore.setState((s) => ({
          deleteStateByWorktreeId: { ...s.deleteStateByWorktreeId, [childKey()]: finishedOwned }
        }))
      }
      return { ok: true as const }
    }
  })
  render(
    <DeleteNestedWorktreesDialog
      target={{ id: PARENT.id, executionHostId: 'local' }}
      worktreeName="parent"
      dismissToast={() => {}}
    />
  )
  fireEvent.click(screen.getByRole('button', { name: 'Delete all' }))
  await screen.findByText(CHILD.path)
  fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
  // The final clears run right after this refresh settles.
  await waitFor(() => expect(refreshed).toBe(true))
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(useAppStore.getState().deleteStateByWorktreeId[childKey()]).toBe(
    newerAttempt ? finishedOwned : undefined
  )
})
