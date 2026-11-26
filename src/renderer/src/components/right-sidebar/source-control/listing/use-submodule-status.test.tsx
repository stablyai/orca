// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type {
  GitStatusEntry,
  GitStatusResult
} from '../../../../../../shared/git/status/git-status-types'
import { ORCA_WORKTREE_FILE_CHANGE_EVENT } from '@/runtime/files/watching/worktree-file-change-event'
import { useAppStore } from '@/store/index'
import { useSourceControlSubmoduleStatus } from './use-submodule-status'

const client = vi.hoisted(() => ({
  submoduleStatus: vi.fn<() => Promise<GitStatusResult>>()
}))
vi.mock('@/runtime/source-control/git/runtime-git-status-client', () => ({
  getRuntimeGitSubmoduleStatus: client.submoduleStatus
}))

const WORKTREE_ID = 'wt-sub'
const initialGitStatusByWorktree = useAppStore.getState().gitStatusByWorktree

afterEach(() => {
  cleanup()
  client.submoduleStatus.mockReset()
  useAppStore.setState({ gitStatusByWorktree: initialGitStatusByWorktree })
})

const gitlink: GitStatusEntry = {
  path: 'modules/widget',
  status: 'modified',
  area: 'unstaged',
  submodule: { commitChanged: false, trackedChanges: true, untrackedChanges: false }
}
const KEY = 'unstaged::modules/widget'
const LOCAL_TARGET = { kind: 'local' } as const

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

function renderExpanded(entries: GitStatusEntry[]) {
  const hook = renderHook(() =>
    useSourceControlSubmoduleStatus({
      activeWorktreeId: WORKTREE_ID,
      worktreePath: '/repo',
      activeRepoTarget: LOCAL_TARGET,
      entries
    })
  )
  act(() => hook.result.current.toggleSubmodule(gitlink))
  return hook
}

function changeFile(absolutePath: string): void {
  window.dispatchEvent(
    new CustomEvent(ORCA_WORKTREE_FILE_CHANGE_EVENT, {
      detail: {
        payload: { worktreePath: '/repo', events: [{ kind: 'update', absolutePath }] },
        runtimeEnvironmentId: null
      }
    })
  )
}

async function acceptEqualParentRead(entries: GitStatusEntry[]): Promise<void> {
  act(() => {
    useAppStore.getState().setGitStatus(WORKTREE_ID, { entries, conflictOperation: 'unknown' })
  })
  await flush()
}

it('reports a failed inner status read as an error, not an empty submodule', async () => {
  client.submoduleStatus.mockResolvedValue({
    entries: [],
    conflictOperation: 'unknown',
    readError: 'fatal: detected dubious ownership'
  })
  const hook = renderExpanded([gitlink])
  await flush()
  expect(hook.result.current.submoduleStatusByKey[KEY]).toEqual({
    status: 'error',
    error: 'fatal: detected dubious ownership'
  })
})

it('keeps rows a failed working read still returned for a moved gitlink', async () => {
  const rangeRows: GitStatusEntry[] = [{ path: 'src/a.ts', status: 'modified', area: 'unstaged' }]
  client.submoduleStatus.mockResolvedValue({
    entries: rangeRows,
    conflictOperation: 'unknown',
    readError: 'status timed out'
  })
  const hook = renderExpanded([gitlink])
  await flush()
  expect(hook.result.current.submoduleStatusByKey[KEY]).toEqual({
    status: 'loaded',
    entries: rangeRows,
    error: 'status timed out'
  })
})

it('re-reads only submodules with inner file changes and keeps rows on a failed re-read', async () => {
  const entries = [gitlink]
  const shown: GitStatusEntry[] = [{ path: 'src/a.ts', status: 'modified', area: 'unstaged' }]
  client.submoduleStatus.mockResolvedValue({ entries: shown, conflictOperation: 'unknown' })
  useAppStore.getState().setGitStatus(WORKTREE_ID, { entries, conflictOperation: 'unknown' })
  const hook = renderExpanded(entries)
  await flush()
  const loaded = hook.result.current.submoduleStatusByKey[KEY]
  expect(client.submoduleStatus).toHaveBeenCalledTimes(1)

  changeFile('/repo/src/parent-only.ts')
  await acceptEqualParentRead(entries)
  expect(client.submoduleStatus).toHaveBeenCalledTimes(1)

  changeFile('/repo/modules/widget/src/a.ts')
  await acceptEqualParentRead(entries)
  expect(client.submoduleStatus).toHaveBeenCalledTimes(2)
  // An equal re-read keeps state identity so the child tree is not rebuilt.
  expect(hook.result.current.submoduleStatusByKey[KEY]).toBe(loaded)

  client.submoduleStatus.mockRejectedValue(new Error('rpc timed out'))
  changeFile('/repo/modules/widget/src/b.ts')
  await acceptEqualParentRead(entries)
  expect(hook.result.current.submoduleStatusByKey[KEY]).toEqual({
    status: 'loaded',
    entries: shown,
    error: 'rpc timed out'
  })

  // A failed read retries on the next accepted parent read without a new file change.
  const next: GitStatusEntry[] = [{ path: 'src/new.ts', status: 'untracked', area: 'untracked' }]
  client.submoduleStatus.mockResolvedValue({ entries: next, conflictOperation: 'unknown' })
  await acceptEqualParentRead(entries)
  expect(hook.result.current.submoduleStatusByKey[KEY]).toEqual({ status: 'loaded', entries: next })
})

it('treats a gitlink flag flip with the same status letter as a parent change', () => {
  useAppStore.getState().setGitStatus(WORKTREE_ID, {
    entries: [gitlink],
    conflictOperation: 'unknown'
  })
  const flipped: GitStatusEntry = {
    ...gitlink,
    submodule: { commitChanged: true, trackedChanges: true, untrackedChanges: false }
  }
  useAppStore.getState().setGitStatus(WORKTREE_ID, {
    entries: [flipped],
    conflictOperation: 'unknown'
  })
  expect(useAppStore.getState().gitStatusByWorktree[WORKTREE_ID]).toEqual([flipped])
})
