// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { BranchPickerOptions } from './use-branch-picker'
import type { RuntimeGitLocalBranches } from '../../../../../../shared/worktree/catalog/runtime-worktree-contracts'

const client = vi.hoisted(() => ({
  listRuntimeGitBranches: vi.fn<() => Promise<RuntimeGitLocalBranches>>(),
  searchRuntimeRemoteBranches: vi.fn<() => Promise<unknown>>()
}))
vi.mock('@/runtime/source-control/git/runtime-git-branch-client', () => ({
  listRuntimeGitBranches: client.listRuntimeGitBranches,
  searchRuntimeRemoteBranches: client.searchRuntimeRemoteBranches,
  switchRuntimeGitBranch: vi.fn(),
  branchSwitchExistingBranch: () => null
}))

const { useBranchPicker } = await import('./use-branch-picker')

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  client.listRuntimeGitBranches.mockReset()
  client.searchRuntimeRemoteBranches.mockReset()
})

// Shared references keep the route stable, so only the branch prop changes between renders.
const options: BranchPickerOptions = {
  branch: 'main',
  context: { target: { kind: 'local' }, worktreeId: 'wt', worktreePath: '/repo' },
  repoId: 'repo',
  hostId: 'local',
  hostLabel: 'This computer',
  workspaceLabel: 'repo',
  workspaces: new Map(),
  onOpenWorkspace: () => {},
  onSwitched: () => {}
}

it('re-reads local branches and keeps the query when a terminal checkout changes the branch', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  client.searchRuntimeRemoteBranches.mockResolvedValue({ refs: [], truncated: false })
  client.listRuntimeGitBranches.mockResolvedValueOnce({
    current: 'main',
    branches: ['main', 'manual']
  })
  const picker = renderHook(({ branch }) => useBranchPicker({ ...options, branch }), {
    initialProps: { branch: 'main' }
  })
  act(() => picker.result.current.setOpen(true))
  act(() => picker.result.current.setQuery('ma'))
  await act(() => vi.advanceTimersByTimeAsync(500))
  expect(picker.result.current.rows.find((row) => row.current)?.label).toBe('main')

  client.listRuntimeGitBranches.mockResolvedValueOnce({
    current: 'manual',
    branches: ['main', 'manual']
  })
  picker.rerender({ branch: 'manual' })
  await act(() => vi.advanceTimersByTimeAsync(500))

  expect(client.listRuntimeGitBranches).toHaveBeenCalledTimes(2)
  expect(picker.result.current.query).toBe('ma')
  const localRows = picker.result.current.rows.filter((row) => row.target.kind === 'local')
  expect(localRows.map((row) => [row.label, Boolean(row.current)])).toEqual([
    ['manual', true],
    ['main', false]
  ])
})
