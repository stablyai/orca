// @vitest-environment happy-dom
// A kept worktree has no row and refuses saves: without the copy its unsaved text is out of reach for good.
import { expect, it, vi } from 'vitest'
import type * as ClosedFiles from './closed-unsaved-files-toast'
import { TEST_REPO } from '@/store/repos/repo.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'

const opened = vi.hoisted((): string[] => [])
vi.mock('./closed-unsaved-files-toast', async (importOriginal) => ({
  ...(await importOriginal<typeof ClosedFiles>()),
  reopenClosedUnsavedFiles: vi.fn<typeof ClosedFiles.reopenClosedUnsavedFiles>(
    async (files, options) => {
      for (const file of files) {
        opened.push(`${file.workspace?.worktreeId} from ${file.recoveredFrom}: ${file.content}`)
        options?.onOpened?.(file, 'copy')
      }
      return []
    }
  )
}))

const repoId = TEST_REPO.id
const main = makeWorktree({
  id: `${repoId}::/r`,
  repoId,
  path: '/r',
  hostId: 'local',
  isMainWorktree: true
})
const kept = `${repoId}::/away`
const file = '/away/a.txt'

/** A new start of the window, with the session as saved. */
async function start(text: string, activeWorktreeId: string) {
  vi.resetModules()
  const { useAppStore } = await import('@/store/index')
  const { copyUnsavedTextsOfKeptWorktrees } = await import('./kept-worktree-text-copies')
  useAppStore.setState({
    workspaceSessionReady: true,
    repos: [{ ...TEST_REPO, executionHostId: 'local' }],
    worktreesByRepo: { [repoId]: [main] },
    detectedWorktreesByRepo: {
      [repoId]: {
        repoId,
        authoritative: true,
        source: 'git',
        worktrees: [],
        keptWorktreeIds: [kept]
      }
    },
    activeWorktreeId,
    openFiles: [
      {
        id: file,
        filePath: file,
        relativePath: 'a.txt',
        worktreeId: kept,
        language: 'plaintext',
        mode: 'edit',
        isDirty: true
      }
    ],
    editorDrafts: { [file]: text }
  })
  return { useAppStore, copy: copyUnsavedTextsOfKeptWorktrees }
}

it('copies each unsaved text once, also across a restart, and leaves the original', async () => {
  localStorage.clear()
  const { useAppStore, copy } = await start('typed', kept)
  await copy()
  await copy()
  expect(opened).toEqual([`${main.id} from away: typed`])

  useAppStore.setState({ editorDrafts: { [file]: 'typed more' } })
  await copy()
  expect(opened).toHaveLength(1)
  useAppStore.setState({ activeWorktreeId: main.id })
  await copy()
  expect(opened[1]).toBe(`${main.id} from away: typed more`)
  expect(useAppStore.getState().editorDrafts[file]).toBe('typed more')

  const restarted = await start('typed more', main.id)
  await restarted.copy()
  expect(opened).toHaveLength(2)
})
