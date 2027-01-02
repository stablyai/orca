// @vitest-environment happy-dom
// Perf contract for inner repo colors in Files, guarding against the whole-batch rereads of #69567:
// only open repos are read, and an unchanged workspace status reads none again.
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { ORCA_WORKTREE_FILE_CHANGE_EVENT } from '@/runtime/files/watching/worktree-file-change-event'
import { notifyUnchangedGitStatus } from '@/store/slices/editor/git/unchanged-git-status-listeners'
import type { GitStatusEntry } from '#shared/git/status/git-status-types'
import { createFileExplorerRowProjection } from './file-explorer-row-projection'
import { useFileExplorerInnerRepoStatus } from './use-file-explorer-inner-repo-status'

vi.mock('@/lib/workspace/ownership/worktree-git-copy', () => ({
  resolveWorktreeGitCopyNow: () => ({ transport: { kind: 'local' } })
}))

const initial = useAppStore.getState()
const initialApi = window.api
let reads: string[] = []

beforeEach(() => {
  vi.useFakeTimers()
  reads = []
  const submoduleStatus = async ({ submodulePath }: { submodulePath: string }) => {
    reads.push(submodulePath)
    return { entries: [{ path: 'a.ts', status: 'modified', area: 'unstaged' }] }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook calls only the read under count.
  window.api = { git: { submoduleStatus } } as unknown as typeof window.api
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  window.api = initialApi
  useAppStore.setState(initial, true)
})

const settle = () => act(async () => vi.advanceTimersByTimeAsync(10_000))

function renderInnerRepos(repoCount: number, openCount: number) {
  const names = Array.from({ length: repoCount }, (_, index) => `repo-${index}`)
  const rowProjection = createFileExplorerRowProjection(
    names.map((name) => ({
      name,
      path: `/project/${name}`,
      relativePath: name,
      isDirectory: true,
      depth: 0
    }))
  )
  const input = (open: number, worktreePath: string | null = '/project') => ({
    activeRepo: null,
    activeWorktreeId: 'W1',
    entries: names.map((name): GitStatusEntry => ({
      path: `${name}/`,
      status: 'untracked',
      area: 'untracked'
    })),
    expanded: new Set(names.slice(0, open).map((name) => `/project/${name}`)),
    ignoreCase: false,
    rowProjection,
    worktreePath
  })
  const hook = renderHook(useFileExplorerInnerRepoStatus, { initialProps: input(openCount) })
  return { ...hook, show: (open: number, path?: string | null) => hook.rerender(input(open, path)) }
}

const changeFile = (absolutePath: string) =>
  window.dispatchEvent(
    new CustomEvent(ORCA_WORKTREE_FILE_CHANGE_EVENT, {
      detail: {
        runtimeEnvironmentId: null,
        payload: { worktreePath: '/project', events: [{ kind: 'update', absolutePath }] }
      }
    })
  )

it.each([
  [0, 0],
  [1, 1],
  [10, 10],
  [100, 10]
])('reads %i open repos %i times and no closed one', async (open, expected) => {
  renderInnerRepos(100, open)
  await settle()
  expect(reads).toHaveLength(expected)
})

it('reads again only the repo that changed', async () => {
  const { result, show } = renderInnerRepos(10, 10)
  await settle()
  expect(result.current.innerRepoStatuses.size).toBe(10)
  reads = []

  // An equal workspace status, as new rows and as an unchanged read.
  show(10)
  notifyUnchangedGitStatus('W1')
  await settle()
  expect(reads).toEqual([])

  changeFile('/project/README.md')
  await settle()
  expect(reads).toEqual([])

  changeFile('/project/repo-3/a.ts')
  await settle()
  expect(reads).toEqual(['repo-3'])
})

it('reads nothing while Files is hidden, and open repos once when it shows again', async () => {
  const { show } = renderInnerRepos(10, 1)
  await settle()
  reads = []
  show(1, null)
  changeFile('/project/repo-0/a.ts')
  await settle()
  expect(reads).toEqual([])

  show(1)
  await settle()
  expect(reads).toEqual(['repo-0'])
})
