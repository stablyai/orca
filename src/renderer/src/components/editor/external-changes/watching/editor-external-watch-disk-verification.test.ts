import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDiskBaselineSignature } from '../../../../../../shared/file-write/disk-baseline-signature'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { EditorExternalWatchTarget } from './editor-external-watch-targets'

const mocks = vi.hoisted(() => {
  const openFiles: OpenFile[] = []
  return {
    openFiles,
    readRuntimeFileContent: vi.fn(),
    markFileChangedOnDisk: vi.fn(),
    clearSelfMoveEcho: vi.fn()
  }
})

vi.mock('@/store', () => ({
  useAppStore: {
    getState: () => ({
      openFiles: mocks.openFiles,
      clearSelfMoveEcho: mocks.clearSelfMoveEcho
    })
  }
}))

vi.mock('@/runtime/files/reads/runtime-file-read-client', () => ({
  readEditorRuntimeFileContent: (...args: unknown[]) => mocks.readRuntimeFileContent(...args)
}))

vi.mock('@/components/editor/external-changes/editor-changed-on-disk-mark', () => ({
  markFileChangedOnDisk: (...args: unknown[]) => mocks.markFileChangedOnDisk(...args)
}))

import { scheduleEditorChangedOnDiskMark } from './editor-external-watch-disk-verification'

const target: EditorExternalWatchTarget = {
  worktreeId: 'wt-1',
  worktreePath: '/Users/dev/Dropbox/notes',
  connectionId: undefined,
  runtimeEnvironmentId: null
}

const notification = {
  worktreeId: target.worktreeId,
  worktreePath: target.worktreePath,
  relativePath: 'todo.md',
  runtimeEnvironmentId: null
}

function makeDirtyTab(overrides: Partial<OpenFile> = {}): OpenFile {
  return {
    id: 'tab-1',
    worktreeId: target.worktreeId,
    filePath: '/Users/dev/Dropbox/notes/todo.md',
    relativePath: 'todo.md',
    language: 'markdown',
    isDirty: true,
    mode: 'edit',
    lastKnownDiskSignature: getDiskBaselineSignature('saved version\n'),
    ...overrides
  }
}

describe('scheduleEditorChangedOnDiskMark', () => {
  beforeEach(() => {
    mocks.openFiles = []
    mocks.readRuntimeFileContent.mockReset()
    mocks.markFileChangedOnDisk.mockReset()
    mocks.clearSelfMoveEcho.mockReset()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('ignores late metadata/xattr watcher events when disk still matches lastKnownDiskSignature', async () => {
    mocks.openFiles = [makeDirtyTab()]
    mocks.readRuntimeFileContent.mockResolvedValue({
      content: 'saved version\n',
      isBinary: false
    })

    scheduleEditorChangedOnDiskMark(target, notification, ['tab-1'])
    await vi.waitFor(() => expect(mocks.readRuntimeFileContent).toHaveBeenCalledTimes(1))
    await Promise.resolve()

    expect(mocks.markFileChangedOnDisk).not.toHaveBeenCalled()
  })

  it('marks dirty tab changed on disk when content genuinely diverges', async () => {
    mocks.openFiles = [makeDirtyTab()]
    mocks.readRuntimeFileContent.mockResolvedValue({
      content: 'edited externally\n',
      isBinary: false
    })

    scheduleEditorChangedOnDiskMark(target, notification, ['tab-1'])
    await vi.waitFor(() => expect(mocks.markFileChangedOnDisk).toHaveBeenCalledTimes(1))
  })

  it('fails closed when baseline is missing or disk read fails', async () => {
    mocks.openFiles = [makeDirtyTab({ id: 'tab-no-baseline', lastKnownDiskSignature: undefined })]
    scheduleEditorChangedOnDiskMark(target, notification, ['tab-no-baseline'])
    expect(mocks.markFileChangedOnDisk).toHaveBeenCalledTimes(1)
    expect(mocks.readRuntimeFileContent).not.toHaveBeenCalled()

    mocks.markFileChangedOnDisk.mockReset()
    mocks.openFiles = [makeDirtyTab({ id: 'tab-unreadable' })]
    mocks.readRuntimeFileContent.mockRejectedValue(new Error('EACCES'))
    scheduleEditorChangedOnDiskMark(target, notification, ['tab-unreadable'])
    await vi.waitFor(() => expect(mocks.markFileChangedOnDisk).toHaveBeenCalledTimes(1))
  })
})
