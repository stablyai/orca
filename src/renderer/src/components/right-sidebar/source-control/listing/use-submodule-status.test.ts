// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { toast } from 'sonner'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { GitStatusEntry, GitStatusResult } from '#shared/git/status/git-status-types'
import { useAppStore } from '@/store/index'
import { openUncommittedEntry } from './open-uncommitted-entry'
import { buildSubmoduleChildEntry } from './submodule-expansion'
import { useSourceControlSubmoduleStatus } from './use-submodule-status'

const { readSubmodule } = vi.hoisted(() => ({
  readSubmodule: vi.fn<() => Promise<GitStatusResult>>()
}))
vi.mock('@/runtime/source-control/git/runtime-git-status-client', () => ({
  getRuntimeGitSubmoduleStatus: readSubmodule
}))

const KEY = 'unstaged::modules/widget'
const LOCAL_TARGET = { kind: 'local' } as const
const NO_ENTRIES: GitStatusEntry[] = []
const gitlink: GitStatusEntry = {
  path: 'modules/widget',
  status: 'modified',
  area: 'unstaged',
  submodule: { commitChanged: false, trackedChanges: true, untrackedChanges: false }
}

const inner = (...paths: string[]): GitStatusResult => ({
  entries: paths.map((path) => ({ path, status: 'modified', area: 'unstaged' })),
  conflictOperation: 'unknown'
})

const acceptParentStatus = (worktreeId: string) =>
  act(async () =>
    useAppStore
      .getState()
      .setGitStatus(worktreeId, { entries: [{ ...gitlink }], conflictOperation: 'unknown' })
  )

async function renderExpanded() {
  await acceptParentStatus('wt')
  await acceptParentStatus('other')
  const { result } = renderHook(() =>
    useSourceControlSubmoduleStatus({
      activeWorktreeId: 'wt',
      worktreePath: '/repo',
      activeRepoTarget: LOCAL_TARGET,
      entries: useAppStore((s) => s.gitStatusByWorktree.wt ?? NO_ENTRIES)
    })
  )
  await act(async () => result.current.toggleSubmodule(gitlink))
  return result
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  readSubmodule.mockReset()
  useAppStore.setState({ gitStatusByWorktree: {} })
})

it('keeps a deleted or restored submodule conflict out of the parent conflict session', ({
  onTestFinished
}) => {
  const state = useAppStore.getState()
  onTestFinished(() => {
    useAppStore.setState(state)
    toast.dismiss()
  })
  const conflict = buildSubmoduleChildEntry('vendor', {
    path: 'moved.txt',
    oldPath: 'range.txt',
    area: 'unstaged',
    status: 'modified',
    conflictKind: 'both_modified',
    conflictStatus: 'unresolved',
    conflictStatusSource: 'git'
  })
  openUncommittedEntry(state, 'wt', '/repo', { ...conflict, status: 'deleted' })
  expect(useAppStore.getState().openFiles).toEqual([])
  expect(toast.getToasts()).toMatchObject([{ type: 'info' }])

  openUncommittedEntry(state, 'wt', '/repo', conflict)
  expect(useAppStore.getState().openFiles).toMatchObject([
    {
      mode: 'diff',
      diffSource: 'unstaged',
      relativePath: 'vendor/moved.txt',
      branchOldPath: 'vendor/range.txt'
    }
  ])
  expect(useAppStore.getState().trackedConflictPathsByWorktree).toEqual({})
})

it('edits new submodule Markdown files and keeps the source path for unstaged renames', ({
  onTestFinished
}) => {
  const state = useAppStore.getState()
  onTestFinished(() => useAppStore.setState(state))
  const openChild = (entry: GitStatusEntry) =>
    openUncommittedEntry(state, 'wt', '/repo', buildSubmoduleChildEntry('vendor', entry), {
      preview: false
    })

  openChild({ path: 'notes.md', area: 'untracked', status: 'untracked' })
  openChild({ path: 'guide.md', area: 'unstaged', status: 'added' })
  openChild({ path: 'new.txt', oldPath: 'old.txt', area: 'unstaged', status: 'renamed' })

  expect(useAppStore.getState().openFiles).toMatchObject([
    { mode: 'edit', relativePath: 'vendor/notes.md' },
    { mode: 'edit', relativePath: 'vendor/guide.md' },
    {
      mode: 'diff',
      diffSource: 'unstaged',
      relativePath: 'vendor/new.txt',
      branchOldPath: 'vendor/old.txt'
    }
  ])
})

it('ends on the inner files read after the last equal parent status', async () => {
  const first = Promise.withResolvers<GitStatusResult>()
  readSubmodule.mockReturnValueOnce(first.promise)
  readSubmodule.mockResolvedValue(inner('src/a.ts', 'src/b.ts'))
  const result = await renderExpanded()

  await acceptParentStatus('wt')
  await acceptParentStatus('wt')
  expect(readSubmodule).toHaveBeenCalledTimes(1)
  await act(async () => first.resolve(inner('src/a.ts')))
  expect(readSubmodule).toHaveBeenCalledTimes(2)
  const loaded = result.current.submoduleStatusByKey[KEY]
  expect(loaded).toMatchObject({ entries: inner('src/a.ts', 'src/b.ts').entries })

  // An equal re-read must not re-render the panel; a failed one keeps the rows.
  await acceptParentStatus('wt')
  expect(result.current.submoduleStatusByKey[KEY]).toBe(loaded)
  readSubmodule.mockRejectedValueOnce(new Error('timed out'))
  await acceptParentStatus('wt')
  expect(result.current.submoduleStatusByKey[KEY]).toBe(loaded)
  readSubmodule.mockResolvedValueOnce({ ...inner('src/a.ts'), readError: 'fatal: bad index' })
  await acceptParentStatus('wt')
  expect(result.current.submoduleStatusByKey[KEY]).toBe(loaded)

  const reads = readSubmodule.mock.calls.length
  await acceptParentStatus('other')
  expect(readSubmodule).toHaveBeenCalledTimes(reads)
})

it('never shows a failed inner read as a clean submodule', async () => {
  readSubmodule.mockResolvedValueOnce({ ...inner(), readError: 'fatal: bad object' })
  const result = await renderExpanded()
  expect(result.current.submoduleStatusByKey[KEY]).toEqual({
    status: 'error',
    error: 'fatal: bad object'
  })
})

it('drops a reverted inner file when only the commit range cannot be read', async () => {
  readSubmodule.mockResolvedValueOnce(inner('src/a.ts'))
  const result = await renderExpanded()
  readSubmodule.mockResolvedValueOnce({ ...inner(), submoduleRangeReadError: 'fatal: bad object' })
  await acceptParentStatus('wt')
  expect(result.current.submoduleStatusByKey[KEY]).toEqual({
    status: 'error',
    error: 'fatal: bad object'
  })
})
