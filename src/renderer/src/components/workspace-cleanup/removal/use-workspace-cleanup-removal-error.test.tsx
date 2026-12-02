// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { WorktreeDeleteState } from '@/store/slices/worktrees/teardown/worktree-delete-state-types'
import { getWorktreeDeleteStateKey } from '@/store/slices/worktrees/teardown/worktree-delete-state'
import { makeFacetCandidate as makeCandidate } from '../query/workspace-cleanup-facet.test.fixture'
import type { WorkspaceCleanupBackgroundRemovalArgs } from './settlement/workspace-cleanup-background-removal'
import { useWorkspaceCleanupRemoval } from './use-workspace-cleanup-removal'
import { useWorkspaceCleanupRunStore } from './run/workspace-cleanup-run-store'

const runner = vi.hoisted((): { args: null | { onError?: (error: unknown) => void } } => ({
  args: null
}))
vi.mock('sonner', () => ({ toast: { info: vi.fn(), error: vi.fn(), warning: vi.fn() } }))
// The batch runner is the only stub: its error callback drives the hook's real handleRemovalError.
vi.mock('./settlement/workspace-cleanup-background-removal', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  startWorkspaceCleanupBackgroundRemoval: (args: WorkspaceCleanupBackgroundRemovalArgs) => {
    runner.args = args
  }
}))

beforeEach(() => {
  runner.args = null
  vi.stubGlobal('api', { workspaceCleanup: {} })
  useAppStore.setState(useAppStore.getInitialState(), true)
  useWorkspaceCleanupRunStore.setState({ run: null })
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const candidate = makeCandidate({ executionHostId: 'local' })
const finishedOwned: WorktreeDeleteState = {
  isDeleting: false,
  executionHostId: 'local',
  error: 'Refusing to remove worktree with running agent sessions',
  canForceDelete: true,
  forceDeleteReason: 'running-agent-session',
  sessionRefusal: true,
  attemptId: 7
}

it.each([
  ['keeps a newer finished attempt’s row', true],
  ['clears its own queued overlay', false]
])('a failed cleanup batch %s', (_name, newerAttempt) => {
  const { result } = renderHook(() =>
    useWorkspaceCleanupRemoval({ onDeselect: () => {}, closeModal: () => {} })
  )
  act(() => result.current.confirmRemove([candidate]))
  const key = getWorktreeDeleteStateKey(useAppStore.getState(), candidate.worktreeId, 'local')
  expect(useAppStore.getState().deleteStateByWorktreeId[key]).toMatchObject({ phase: 'queued' })
  if (newerAttempt) {
    // A Delete from the sidebar finished with a refusal while this batch was still running.
    useAppStore.setState((s) => ({
      deleteStateByWorktreeId: { ...s.deleteStateByWorktreeId, [key]: finishedOwned }
    }))
  }
  act(() => runner.args!.onError?.(new Error('batch failed')))
  expect(useAppStore.getState().deleteStateByWorktreeId[key]).toBe(
    newerAttempt ? finishedOwned : undefined
  )
})
