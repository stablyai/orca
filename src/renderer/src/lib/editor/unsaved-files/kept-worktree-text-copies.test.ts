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
        keptWorktreeIds: [keptId],
        keptWorktreeIdsByHost: { local: [keptId] }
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
  const copyTexts = start('typed')
  await copyTexts()
  expect(opened).toHaveLength(2)
  // The same run can save later on.
  session.saves = true
  await copyTexts()
  await start('typed')()
  expect(opened).toHaveLength(2)
})

it('remembers a copy only once main kept its text, and never opens a second one beside it', async () => {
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
  const run = async (copyText: string | null): Promise<void> => {
    const copyTexts = start('typed')
    useAppStore.setState((state) => ({
      openFiles: [...state.openFiles, copy],
      editorDrafts: { ...state.editorDrafts, ...(copyText === null ? {} : { copy: copyText }) }
    }))
    await copyTexts()
  }
  // The copy came back empty, or the user went on typing in it.
  await run(null)
  await run('typed and more')
  expect(opened).toHaveLength(2)
  await run('typed')
  expect(opened).toHaveLength(2)
  // Not remembered: main did not keep the copy's text.
  await run(null)
  expect(opened).toHaveLength(3)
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
  await run('typed')
  await run(null)
  expect(opened).toHaveLength(3)
})

it('copies again when the first copy was thrown away before the worktree went missing again', async () => {
  localStorage.clear()
  opened.length = 0
  const onDisk = { copy: true }
  vi.stubGlobal('api', { fs: { pathExists: async () => onDisk.copy } })
  const copyTexts = start('typed')
  const keptListing = useAppStore.getState().detectedWorktreesByRepo
  const copy: OpenFile = {
    id: 'copy',
    filePath: '/r/a (recovered from away).txt',
    relativePath: 'a (recovered from away).txt',
    worktreeId: main.id,
    language: 'plaintext',
    mode: 'edit',
    isDirty: false
  }
  const [original] = useAppStore.getState().openFiles
  const goAwayAgain = async (): Promise<void> => {
    useAppStore.setState({
      worktreesByRepo: {
        [repoId]: [main, makeWorktree({ id: kept, repoId, path: '/away', hostId: 'local' })]
      },
      detectedWorktreesByRepo: {}
    })
    await copyTexts()
    useAppStore.setState({
      worktreesByRepo: { [repoId]: [main] },
      detectedWorktreesByRepo: keptListing
    })
    await copyTexts()
  }
  useAppStore.setState({ openFiles: [original!, copy] })
  await copyTexts()
  await goAwayAgain()
  useAppStore.setState({ openFiles: [original!] })
  await goAwayAgain()
  expect(opened).toHaveLength(1)

  onDisk.copy = false
  await copyTexts()
  expect(opened).toHaveLength(1)
  await goAwayAgain()
  expect(opened).toHaveLength(2)
  vi.unstubAllGlobals()
})

it('opens no file in another project when its own has no other workspace', async () => {
  localStorage.clear()
  opened.length = 0
  const copyTexts = start('typed')
  const other = makeWorktree({ id: 'other::/o', repoId: 'other', path: '/o', hostId: 'local' })
  useAppStore.setState({
    repos: [
      { ...TEST_REPO, executionHostId: 'local' },
      { ...TEST_REPO, id: 'other', path: '/o', executionHostId: 'local' }
    ],
    worktreesByRepo: { [repoId]: [{ ...main, isBare: true }], other: [other] },
    activeWorktreeId: main.id
  })
  await copyTexts()
  useAppStore.setState({ activeWorktreeId: other.id })
  await copyTexts()
  expect(opened).toEqual([])
})

it('leaves a thrown-away copy closed while Git lists the kept worktree in another spelling', async () => {
  localStorage.clear()
  opened.length = 0
  vi.stubGlobal('api', { fs: { pathExists: async () => false } })
  const copyTexts = start('typed', `${repoId}::C:\\w\\away`)
  useAppStore.setState({
    worktreesByRepo: {
      [repoId]: [
        main,
        makeWorktree({ id: `${repoId}::C:/w/away`, repoId, path: 'C:/w/away', hostId: 'local' })
      ]
    }
  })
  const [original] = useAppStore.getState().openFiles
  const copy = { ...original!, id: 'copy', filePath: 'C:/r/a (recovered from away).txt' }
  useAppStore.setState({ openFiles: [original!, { ...copy, worktreeId: main.id }] })
  await copyTexts()
  useAppStore.setState({ openFiles: [original!] })
  await copyTexts()
  await copyTexts()
  expect(opened).toHaveLength(1)
  vi.unstubAllGlobals()
})
