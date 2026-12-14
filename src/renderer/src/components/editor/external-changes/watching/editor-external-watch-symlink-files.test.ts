// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { FsChangedPayload } from '../../../../../../shared/file-watch/filesystem-change-event'
import {
  ORCA_WORKTREE_FILE_CHANGE_EVENT,
  type WorktreeFileChangeEventDetail
} from '../../../../runtime/files/watching/worktree-file-change-event'
import type * as DiskVerification from './editor-external-watch-disk-verification'
import { scheduleDebouncedEditorExternalReload } from './editor-external-watch-disk-verification'
import {
  buildEditorExternalWatchEventHandler,
  EXTERNAL_MUTATION_DEBOUNCE_MS
} from './editor-external-watch-event-reconciliation'
import { SymlinkedTabFiles } from './editor-external-watch-symlink-files'
import type { EditorExternalWatchTarget } from './editor-external-watch-targets'

vi.mock('./editor-external-watch-disk-verification', async (importOriginal) => ({
  ...(await importOriginal<typeof DiskVerification>()),
  scheduleDebouncedEditorExternalReload: vi.fn()
}))

const initial = useAppStore.getState()
const target: EditorExternalWatchTarget = {
  worktreeId: 'wt',
  worktreePath: '/repo',
  connectionId: undefined,
  runtimeEnvironmentId: null
}
// Per path, so a test can retarget the link to another path.
const resolveSymlinkedFile = vi.fn(async (filePath: string): Promise<string | null> =>
  filePath === '/repo/link.md' ? '/repo/target.md' : null
)
const resolveSymlinkedFiles = vi.fn(
  ({ filePaths }: { rootPath: string; filePaths: string[] }): Promise<(string | null)[]> =>
    Promise.all(filePaths.map((filePath) => resolveSymlinkedFile(filePath)))
)

beforeEach(() => {
  vi.stubGlobal('api', { fs: { resolveSymlinkedFiles } })
})

afterEach(() => {
  vi.useRealTimers()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
  useAppStore.setState(initial, true)
})

const reloadedPaths = (): string[] =>
  vi
    .mocked(scheduleDebouncedEditorExternalReload)
    .mock.calls.map(([notification]) => notification.relativePath)

const payloadOf = (...events: FsChangedPayload['events']): FsChangedPayload => ({
  worktreePath: '/repo',
  events
})

async function openLinkedTabs(): Promise<SymlinkedTabFiles> {
  for (const relativePath of ['link.md', 'plain.md']) {
    useAppStore.getState().openFile({
      filePath: `/repo/${relativePath}`,
      relativePath,
      worktreeId: 'wt',
      language: 'markdown',
      mode: 'edit'
    })
  }
  const files = new SymlinkedTabFiles()
  files.sync(useAppStore.getState().openFiles, [target])
  await settleResolves(2)
  return files
}

async function settleResolves(calls: number): Promise<void> {
  await vi.waitFor(() => expect(resolveSymlinkedFile).toHaveBeenCalledTimes(calls))
  await Promise.resolve()
}

function handlerFor(
  files: SymlinkedTabFiles
): ReturnType<typeof buildEditorExternalWatchEventHandler> {
  return buildEditorExternalWatchEventHandler(
    () => target,
    (payload, runtimeEnvironmentId) => files.withLinkEvents(payload, runtimeEnvironmentId)
  )
}

it('reloads the link.md tab for an update the watch reports under target.md', async () => {
  const files = await openLinkedTabs()
  const dispatched: FsChangedPayload[] = []
  const onFileChange = (event: CustomEvent<WorktreeFileChangeEventDetail>): void => {
    dispatched.push(event.detail.payload)
  }
  window.addEventListener(ORCA_WORKTREE_FILE_CHANGE_EVENT, onFileChange)
  const targetUpdate = payloadOf({ kind: 'update', absolutePath: '/repo/target.md' })

  const withoutLinks = buildEditorExternalWatchEventHandler(() => target)
  withoutLinks.handleFsChanged(targetUpdate)
  withoutLinks.dispose()
  expect(reloadedPaths()).toEqual([])

  const { handleFsChanged, dispose } = handlerFor(files)
  handleFsChanged(targetUpdate)
  expect(reloadedPaths()).toEqual(['link.md'])
  expect(dispatched[1]).toBe(targetUpdate)
  window.removeEventListener(ORCA_WORKTREE_FILE_CHANGE_EVENT, onFileChange)
  dispose()
})

it('copies no link events into an SSH payload at the same path', async () => {
  const files = await openLinkedTabs()
  const { handleFsChanged, dispose } = buildEditorExternalWatchEventHandler(
    () => ({ ...target, connectionId: 'ssh-1' }),
    (payload, runtimeEnvironmentId) => files.withLinkEvents(payload, runtimeEnvironmentId)
  )
  handleFsChanged({
    ...payloadOf({ kind: 'update', absolutePath: '/repo/target.md' }),
    connectionId: 'ssh-1'
  })
  expect(reloadedPaths()).toEqual([])
  dispose()
})

it('follows a link that an event at the link retargets', async () => {
  const files = await openLinkedTabs()
  const { handleFsChanged, dispose } = handlerFor(files)
  resolveSymlinkedFile.mockResolvedValueOnce('/repo/other.md')
  handleFsChanged(payloadOf({ kind: 'create', absolutePath: '/repo/link.md' }))
  await settleResolves(3)
  expect(resolveSymlinkedFiles).toHaveBeenLastCalledWith({
    rootPath: '/repo',
    filePaths: ['/repo/link.md']
  })
  vi.mocked(scheduleDebouncedEditorExternalReload).mockClear()

  vi.useFakeTimers()
  handleFsChanged(payloadOf({ kind: 'delete', absolutePath: '/repo/target.md' }))
  await vi.advanceTimersByTimeAsync(EXTERNAL_MUTATION_DEBOUNCE_MS * 2)
  const linkTab = useAppStore.getState().openFiles.find((file) => file.relativePath === 'link.md')
  expect(linkTab?.externalMutation).toBeUndefined()

  handleFsChanged(payloadOf({ kind: 'update', absolutePath: '/repo/other.md' }))
  expect(reloadedPaths()).toEqual(['link.md'])
  dispose()
})

it('keeps a tab whose old target is deleted after an intermediate link was retargeted', async () => {
  // Why: link.md -> alias.md -> target.md; alias.md now points at other.md, an event the link's own path never sees.
  const files = await openLinkedTabs()
  const { handleFsChanged, dispose } = handlerFor(files)
  resolveSymlinkedFile.mockResolvedValueOnce('/repo/other.md')
  vi.useFakeTimers()
  handleFsChanged(payloadOf({ kind: 'delete', absolutePath: '/repo/target.md' }))
  await settleResolves(3)
  await vi.advanceTimersByTimeAsync(EXTERNAL_MUTATION_DEBOUNCE_MS * 2)
  const linkTab = useAppStore.getState().openFiles.find((file) => file.relativePath === 'link.md')
  expect(linkTab?.externalMutation).toBeUndefined()

  handleFsChanged(payloadOf({ kind: 'update', absolutePath: '/repo/other.md' }))
  expect(reloadedPaths()).toEqual(['link.md'])
  dispose()
})

it('stops copying target events to a link left dangling by its target delete', async () => {
  const files = await openLinkedTabs()
  resolveSymlinkedFile.mockResolvedValueOnce(null)
  const deleted = payloadOf({ kind: 'delete', absolutePath: '/repo/target.md' })
  expect(files.withLinkEvents(deleted, null)).toBe(deleted)
  await settleResolves(3)
  const recreated = payloadOf({ kind: 'create', absolutePath: '/repo/target.md' })
  expect(files.withLinkEvents(recreated, null)).toBe(recreated)
})

it('resolves links again after an overflow or a resync of their root', async () => {
  const files = await openLinkedTabs()
  files.withLinkEvents(payloadOf({ kind: 'overflow', absolutePath: '/repo' }), null)
  await settleResolves(3)
  files.withLinkEvents({ ...payloadOf(), resync: true }, null)
  await settleResolves(4)
  files.withLinkEvents(payloadOf({ kind: 'overflow', absolutePath: '/elsewhere' }), null)
  expect(resolveSymlinkedFile).toHaveBeenCalledTimes(4)
})

it('checks every tab opened in one pass with one request per root', async () => {
  await openLinkedTabs()
  expect(resolveSymlinkedFiles).toHaveBeenCalledTimes(1)
  expect(resolveSymlinkedFiles).toHaveBeenCalledWith({
    rootPath: '/repo',
    filePaths: ['/repo/link.md', '/repo/plain.md']
  })
})

it('checks only newly opened tabs and forgets closed ones', async () => {
  const files = await openLinkedTabs()
  files.sync(useAppStore.getState().openFiles, [target])
  expect(resolveSymlinkedFile).toHaveBeenCalledTimes(2)

  useAppStore.getState().closeFile('/repo/link.md')
  expect(useAppStore.getState().openFiles.map((file) => file.relativePath)).toEqual(['plain.md'])
  files.sync(useAppStore.getState().openFiles, [target])
  const update = payloadOf({ kind: 'update', absolutePath: '/repo/target.md' })
  expect(files.withLinkEvents(update, null)).toBe(update)
})

it('asks to watch an outside target folder while its link tab is open, and reloads the tab from it', async () => {
  resolveSymlinkedFile.mockResolvedValueOnce('/home/notes/target.md')
  const foldersKeys: string[] = []
  useAppStore.getState().openFile({
    filePath: '/repo/link.md',
    relativePath: 'link.md',
    worktreeId: 'wt',
    language: 'markdown',
    mode: 'edit'
  })
  const files = new SymlinkedTabFiles((key) => foldersKeys.push(key))
  files.sync(useAppStore.getState().openFiles, [target])
  await settleResolves(1)
  expect(foldersKeys.map((key) => JSON.parse(key))).toEqual([
    [JSON.stringify(['wt::/repo::local::client::literal', '/home/notes', '/home/notes'])]
  ])

  const { handleFsChanged, dispose } = handlerFor(files)
  handleFsChanged({
    worktreePath: '/home/notes',
    events: [{ kind: 'update', absolutePath: '/home/notes/target.md' }]
  })
  expect(reloadedPaths()).toEqual(['link.md'])
  dispose()

  useAppStore.getState().closeFile('/repo/link.md')
  files.sync(useAppStore.getState().openFiles, [target])
  expect(foldersKeys.at(-1)).toBe('[]')
})

async function openOutsideLinkedTab(foldersKeys: string[]): Promise<SymlinkedTabFiles> {
  resolveSymlinkedFile.mockResolvedValueOnce('/home/notes/target.md')
  useAppStore.getState().openFile({
    filePath: '/repo/link.md',
    relativePath: 'link.md',
    worktreeId: 'wt',
    language: 'markdown',
    mode: 'edit'
  })
  const files = new SymlinkedTabFiles((key) => foldersKeys.push(key))
  files.sync(useAppStore.getState().openFiles, [target])
  await settleResolves(1)
  return files
}

it('keeps following an outside target that is deleted and recreated', async () => {
  const foldersKeys: string[] = []
  const files = await openOutsideLinkedTab(foldersKeys)
  const outside = (event: FsChangedPayload['events'][number]): FsChangedPayload => ({
    worktreePath: '/home/notes',
    events: [event]
  })
  resolveSymlinkedFile.mockResolvedValueOnce(null)
  files.withLinkEvents(outside({ kind: 'delete', absolutePath: '/home/notes/target.md' }), null)
  await settleResolves(2)
  expect(foldersKeys).toHaveLength(1)

  const { handleFsChanged, dispose } = handlerFor(files)
  handleFsChanged(outside({ kind: 'create', absolutePath: '/home/notes/target.md' }))
  expect(reloadedPaths()).toEqual(['link.md'])
  dispose()
})

it('drops an outside folder while its workspace is not watched, and asks again when it is', async () => {
  const foldersKeys: string[] = []
  const files = await openOutsideLinkedTab(foldersKeys)
  const openFiles = useAppStore.getState().openFiles
  files.sync(openFiles, [])
  expect(foldersKeys.at(-1)).toBe('[]')
  files.sync(openFiles, [target])
  expect(foldersKeys.at(-1)).toBe(foldersKeys[0])
})
