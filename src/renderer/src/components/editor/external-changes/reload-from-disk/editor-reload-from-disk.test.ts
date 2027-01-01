import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { FileContent } from '../../loading/editor-panel-content-types'
import { getDiskBaselineSignature } from '#shared/file-write/disk-baseline-signature'

const mocks = vi.hoisted(() => {
  const openFiles: OpenFile[] = []
  const flushResults: boolean[] = []
  return {
    state: { openFiles, setExternalMutation: vi.fn() },
    read: vi.fn(),
    notify: vi.fn(),
    markChanged: vi.fn(),
    selfWrite: vi.fn(),
    marks: { count: 0 },
    framesFlushed: true,
    frameOpen: false,
    flushResults
  }
})

vi.mock('@/store/index', () => ({ useAppStore: { getState: () => mocks.state } }))
vi.mock('@/runtime/files/reads/runtime-file-read-client', () => ({
  readEditorRuntimeFileContent: mocks.read
}))
vi.mock('@/lib/workspace/ownership/connection-context', () => ({
  getConnectionIdForFile: () => null
}))
vi.mock('@/lib/files/access/local-file-access', () => ({
  editorTabFileAccess: () => undefined,
  isClientLocalReadOnlyTab: () => false
}))
vi.mock('@/lib/editor/file-operations/editor-file-operation-owner', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  acquireEditorFileOperation: () => ({
    context: { target: { kind: 'local' } },
    assertCurrent: () => {}
  })
}))
vi.mock('@/lib/workspace/ownership/worktree-runtime-owner-index', () => ({
  findFirstIndexedWorktree: () => ({ path: '/repo' })
}))
vi.mock('@/store/workspaces/catalog/workspace-record-fields', () => ({
  selectWorktreesByRepo: () => ({})
}))
vi.mock('@/lib/editor/autosave/editor-autosave', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  notifyEditorExternalFileChange: mocks.notify
}))
vi.mock('../editor-changed-on-disk-mark', () => ({ markFileChangedOnDisk: mocks.markChanged }))
vi.mock('../editor-conflict-report-count', () => ({
  noteEditorConflictReport: () => {},
  watchEditorConflictReports: () => {
    const start = mocks.marks.count
    return { reported: () => mocks.marks.count !== start, stop: () => {} }
  }
}))
vi.mock('@/lib/editor/external-changes/editor-self-write-registry', () => ({
  getRecentSelfWrite: mocks.selfWrite
}))
// Each tab is its own model in these tests; sibling rules are covered by the save-queue suites.
vi.mock('../../save/queue/editor-save-disk-precondition', () => ({
  editorModelSiblingTabs: (_state: unknown, file: OpenFile) => [
    mocks.state.openFiles.find((tab) => tab.id === file.id) ?? file
  ],
  isEditorModelDirty: (_state: unknown, file: OpenFile) =>
    mocks.state.openFiles.find((tab) => tab.id === file.id)?.isDirty === true
}))
vi.mock('../../save/queue/editor-save-rebaseline', () => ({
  setModelExternalMutation: (state: typeof mocks.state, id: string, value: unknown) =>
    state.setExternalMutation(id, value)
}))

vi.mock('@/store/slices/editor/buffers/editor-pending-flush', () => ({
  flushEditorFrames: async () => mocks.flushResults.shift() ?? mocks.framesFlushed,
  hasEditorFrameFlush: () => mocks.frameOpen
}))
vi.mock('@/lib/workspace/standalone-terminal-workspace', () => ({
  isStandaloneTerminalWorkspace: () => true
}))
vi.mock('@/runtime/files/reads/runtime-file-range-client', () => ({
  statRuntimeReadTarget: async () => ({ size: 2, mtime: 2, isDirectory: false })
}))

const { reloadEditorFileFromDisk } = await import('./editor-reload-from-disk')

const BASE = 'base text'
const shownText: FileContent = { content: BASE, isBinary: false }

function tab(overrides: Partial<OpenFile> = {}): OpenFile {
  return {
    id: '/repo/a.md',
    filePath: '/repo/a.md',
    relativePath: 'a.md',
    worktreeId: 'wt',
    language: 'markdown',
    isDirty: false,
    mode: 'edit',
    lastKnownDiskSignature: getDiskBaselineSignature(BASE),
    ...overrides
  }
}

function open(...tabs: OpenFile[]): void {
  mocks.state.openFiles = tabs
}

describe('reloadEditorFileFromDisk', () => {
  beforeEach(() => {
    mocks.read.mockReset()
    mocks.notify.mockReset()
    mocks.markChanged.mockReset()
    mocks.selfWrite.mockReset().mockReturnValue(null)
    mocks.state.setExternalMutation.mockReset()
    mocks.framesFlushed = true
    mocks.flushResults = []
  })

  it('raises the banner, never reloading, when a dirty model meets a different disk', async () => {
    open(tab({ isDirty: true }))
    mocks.read.mockResolvedValue({ content: 'agent write', isBinary: false })
    expect(await reloadEditorFileFromDisk('/repo/a.md', shownText)).toEqual({
      kind: 'conflict-shown'
    })
    expect(mocks.markChanged).toHaveBeenCalledTimes(1)
    expect(mocks.notify).not.toHaveBeenCalled()
  })

  it('reads again when a save moves the baseline during the read', async () => {
    open(tab({ isDirty: true }))
    const saved = getDiskBaselineSignature('saved text')
    mocks.read
      .mockImplementationOnce(async () => {
        open(tab({ isDirty: true, lastKnownDiskSignature: saved }))
        return { content: BASE, isBinary: false }
      })
      .mockResolvedValueOnce({ content: 'saved text', isBinary: false })
    expect(await reloadEditorFileFromDisk('/repo/a.md', shownText)).toEqual({ kind: 'unchanged' })
    expect(mocks.read).toHaveBeenCalledTimes(2)
    expect(mocks.markChanged).not.toHaveBeenCalled()
  })

  it('keeps an edit made during a failing read of a deleted file', async () => {
    open(tab())
    mocks.read.mockImplementation(async () => {
      open(tab({ isDirty: true }))
      throw new Error("ENOENT: no such file or directory, open '/repo/a.md'")
    })
    expect(await reloadEditorFileFromDisk('/repo/a.md', shownText)).toMatchObject({
      kind: 'read-failed'
    })
    expect(mocks.notify).not.toHaveBeenCalled()
  })

  it('replaces nothing when a custom editor frame keeps an edit made during the read', async () => {
    open(tab())
    // First flush (before the read) succeeds; the one after the read finds an edit it can't hand over.
    mocks.flushResults = [true, false]
    mocks.read.mockResolvedValue({ content: 'agent write', isBinary: false })
    expect(await reloadEditorFileFromDisk('/repo/a.md', shownText)).toEqual({
      kind: 'cannot-check-dirty'
    })
    expect(mocks.notify).not.toHaveBeenCalled()
  })

  it('leaves a changed image alone while a custom editor frame shows it', async () => {
    open(tab())
    const image: FileContent = {
      content: '',
      isBinary: true,
      byteSource: { target: { kind: 'local' }, filePath: '/repo/a.md', worktreeId: 'wt' },
      snapshot: { size: 1, mtime: 1, isDirectory: false }
    }
    const reload = () => reloadEditorFileFromDisk('/repo/a.md', image, { background: true })
    mocks.frameOpen = true
    expect(await reload()).toEqual({ kind: 'skipped' })
    expect(mocks.notify).not.toHaveBeenCalled()
    mocks.frameOpen = false
    expect(await reload()).toEqual({ kind: 'reloaded' })
  })

  it('decides nothing from a clean read that a save overtook', async () => {
    open(tab())
    mocks.read.mockImplementation(async () => {
      open(tab({ lastKnownDiskSignature: getDiskBaselineSignature('saved text') }))
      return { content: BASE, isBinary: false }
    })
    expect(await reloadEditorFileFromDisk('/repo/a.md', shownText)).toEqual({ kind: 'skipped' })
    expect(mocks.notify).not.toHaveBeenCalled()
    expect(mocks.markChanged).not.toHaveBeenCalled()
  })
})
