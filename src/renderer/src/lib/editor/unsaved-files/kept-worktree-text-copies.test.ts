// @vitest-environment happy-dom
// A kept worktree has no row and refuses saves: without the copy its unsaved text is out of reach for good.
import { expect, it, vi } from 'vitest'
import { windowAcknowledgedSessionEntries } from '@/lib/workspace/persistence/workspace-session-acknowledged-entries'
import { useAppStore } from '@/store/index'
import { fingerprintString } from '#shared/text/string-fingerprint'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type * as ClosedFiles from './closed-unsaved-files-toast'
import { createKeptWorktreeTextCopier } from './kept-worktree-text-copies'
import { TEST_REPO } from '@/store/repos/repo.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'

const opened = vi.hoisted((): string[] => [])
const session = vi.hoisted(() => ({ saves: true }))
vi.mock('@/lib/workspace/persistence/open-draft-save', () => ({
  saveOpenDraftsNow: async () => {
    if (!session.saves) {
      throw new Error('killed before the save')
    }
  }
}))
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
function start(text: string, keptId = kept): () => Promise<void> {
  useAppStore.setState({
    workspaceSessionReady: true,
    hydrationSucceeded: true,
    repos: [{ ...TEST_REPO, executionHostId: 'local' }],
    worktreesByRepo: { [repoId]: [main] },
    detectedWorktreesByRepo: {
      [repoId]: {
        repoId,
        authoritative: true,
        source: 'git',
        worktrees: [],
        keptWorktreeIds: [keptId]
      }
    },
    activeWorktreeId: main.id,
    openFiles: [
      {
        id: file,
        filePath: file,
        relativePath: 'a.txt',
        worktreeId: keptId,
        language: 'plaintext',
        mode: 'edit',
        isDirty: true
      }
    ],
    editorDrafts: { [file]: text }
  })
  return createKeptWorktreeTextCopier()
}

it('copies each unsaved text once, also across a restart, and leaves the original', async () => {
  localStorage.clear()
  const copy = start('typed')
  await copy()
  await copy()
  expect(opened).toEqual([`${main.id} from away: typed`])

  useAppStore.setState({ editorDrafts: { [file]: 'typed more' } })
  await copy()
  expect(opened[1]).toBe(`${main.id} from away: typed more`)
  expect(useAppStore.getState().editorDrafts[file]).toBe('typed more')

  await start('typed more')()
  expect(opened).toHaveLength(2)
})

it('does not copy again when a start respells the Windows path of the workspace', async () => {
  const saved = [[`${repoId}::C:\\w\\away\0${file}`, fingerprintString('typed')]]
  localStorage.setItem('orca:kept-worktree-text-copies', JSON.stringify(saved))
  opened.length = 0
  await start('typed', `${repoId}::C:/w/away`)()
  expect(opened).toEqual([])
  await start('typed more', `${repoId}::C:/w/away`)()
  expect(opened).toHaveLength(1)
  await start('typed more', `${repoId}::C:\\w\\away`)()
  expect(opened).toHaveLength(1)
})

it('copies again after a crash before the copy was saved', async () => {
  localStorage.clear()
  opened.length = 0
  session.saves = false
  await start('typed')()
  session.saves = true
  await start('typed')()
  await start('typed')()
  expect(opened).toHaveLength(2)
})

it('copies again after a crash when main did not keep the text of the copy', async () => {
  localStorage.clear()
  opened.length = 0
  const copy: OpenFile = {
    id: 'copy',
    filePath: '/r/a (recovered from away).txt',
    relativePath: 'a (recovered from away).txt',
    worktreeId: main.id,
    language: 'plaintext',
    mode: 'edit',
    isDirty: true
  }
  const run = async (): Promise<void> => {
    const copyTexts = start('typed')
    useAppStore.setState((state) => ({
      openFiles: [...state.openFiles, copy],
      editorDrafts: { ...state.editorDrafts, copy: 'typed' }
    }))
    await copyTexts()
  }
  await run()
  await run()
  expect(opened).toHaveLength(2)
  windowAcknowledgedSessionEntries.seed('local', {
    openFilesByWorktree: {
      [main.id]: [
        {
          filePath: copy.filePath,
          relativePath: copy.relativePath,
          worktreeId: main.id,
          language: 'plaintext',
          dirtyDraftContent: 'typed'
        }
      ]
    }
  })
  await run()
  await run()
  expect(opened).toHaveLength(3)
})
