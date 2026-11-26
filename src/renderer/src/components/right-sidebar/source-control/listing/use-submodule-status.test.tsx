// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type {
  GitStatusEntry,
  GitStatusResult
} from '../../../../../../shared/git/status/git-status-types'
import { useAppStore } from '@/store/index'
import { useSourceControlSubmoduleStatus } from './use-submodule-status'

const client = vi.hoisted(() => ({
  submoduleStatus: vi.fn<() => Promise<GitStatusResult>>()
}))
vi.mock('@/runtime/source-control/git/runtime-git-status-client', () => ({
  getRuntimeGitSubmoduleStatus: client.submoduleStatus
}))

afterEach(() => {
  cleanup()
  client.submoduleStatus.mockReset()
})

const gitlink: GitStatusEntry = {
  path: 'modules/widget',
  status: 'modified',
  area: 'unstaged',
  submodule: { commitChanged: false, trackedChanges: true, untrackedChanges: false }
}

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
      activeWorktreeId: 'wt-sub',
      worktreePath: '/repo',
      activeRepoTarget: LOCAL_TARGET,
      entries
    })
  )
  act(() => hook.result.current.toggleSubmodule(gitlink))
  return hook
}

it('reports a failed inner status read as an error, not an empty submodule', async () => {
  client.submoduleStatus.mockResolvedValue({
    entries: [],
    conflictOperation: 'unknown',
    readError: 'fatal: detected dubious ownership'
  })
  const hook = renderExpanded([gitlink])
  await flush()
  expect(hook.result.current.submoduleStatusByKey['unstaged::modules/widget']).toEqual({
    status: 'error',
    error: 'fatal: detected dubious ownership'
  })
})

it('re-reads expanded children when a parent refresh keeps the same entries', async () => {
  const entries = [gitlink]
  client.submoduleStatus.mockResolvedValue({ entries: [], conflictOperation: 'unknown' })
  useAppStore.getState().setGitStatus('wt-sub', { entries, conflictOperation: 'unknown' })
  const hook = renderExpanded(entries)
  await flush()
  client.submoduleStatus.mockResolvedValue({
    entries: [{ path: 'src/new.ts', status: 'untracked', area: 'untracked' }],
    conflictOperation: 'unknown'
  })
  act(() => {
    useAppStore.getState().setGitStatus('wt-sub', { entries, conflictOperation: 'unknown' })
  })
  await flush()
  expect(hook.result.current.submoduleStatusByKey['unstaged::modules/widget']).toEqual({
    status: 'loaded',
    entries: [{ path: 'src/new.ts', status: 'untracked', area: 'untracked' }]
  })
})
