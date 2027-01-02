import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDiskBaselineSignature } from '#shared/file-write/disk-baseline-signature'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { EditorExternalWatchTarget } from '@/lib/editor/external-changes/watching/editor-external-watch-targets'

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

import {
  getOpenFilesForExternalFileChange,
  ORCA_EDITOR_EXTERNAL_FILE_CHANGE_EVENT,
  type EditorPathMutationTarget
} from '@/lib/editor/autosave/editor-autosave'
import {
  scheduleDebouncedEditorExternalReload,
  scheduleEditorChangedOnDiskMark,
  scheduleSelfWriteAwareEditorExternalReload
} from './editor-external-watch-disk-verification'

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
  connectionId: undefined,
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

describe('a reload for the other views of a file', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    mocks.readRuntimeFileContent.mockReset()
    mocks.markFileChangedOnDisk.mockReset()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('leaves out only a tab that the watch has compared with the disk', async () => {
    const reloaded: string[][] = []
    const events = new EventTarget()
    events.addEventListener(ORCA_EDITOR_EXTERNAL_FILE_CHANGE_EVENT, (event) => {
      if (event instanceof CustomEvent) {
        const change: EditorPathMutationTarget = event.detail
        const tabs = getOpenFilesForExternalFileChange(mocks.openFiles, change)
        reloaded.push(tabs.map(({ id }) => id))
      }
    })
    vi.stubGlobal('window', events)
    const preview = makeDirtyTab({ id: 'preview', mode: 'markdown-preview', isDirty: false })
    const edited = [makeDirtyTab(), preview]
    const saved = [makeDirtyTab({ isDirty: false }), preview]

    mocks.openFiles = edited
    scheduleDebouncedEditorExternalReload(notification)
    await vi.runAllTimersAsync()
    expect(reloaded.pop()).toEqual(['preview'])

    // Undone before the reload runs, the tab takes the new text like any clean tab.
    scheduleDebouncedEditorExternalReload(notification)
    mocks.openFiles = saved
    await vi.runAllTimersAsync()
    expect(reloaded.pop()).toEqual(['tab-1', 'preview'])

    // Its first edit came after a harmless event, such as the one for a file Orca just created.
    mocks.readRuntimeFileContent.mockResolvedValue({ content: 'saved version\n', isBinary: false })
    scheduleDebouncedEditorExternalReload(notification)
    mocks.openFiles = edited
    await vi.runAllTimersAsync()
    expect(reloaded.pop()).toEqual(['preview'])
    expect(mocks.markFileChangedOnDisk).not.toHaveBeenCalled()

    // The same after a real change.
    mocks.openFiles = saved
    mocks.readRuntimeFileContent.mockResolvedValue({ content: 'from outside\n', isBinary: false })
    scheduleDebouncedEditorExternalReload(notification)
    mocks.openFiles = edited
    await vi.runAllTimersAsync()
    expect(reloaded.pop()).toEqual(['preview'])
    expect(mocks.markFileChangedOnDisk.mock.calls.map(([, file]) => file.id)).toEqual(['tab-1'])

    // And while Orca reads the disk to tell the change from its own save.
    mocks.openFiles = saved
    mocks.markFileChangedOnDisk.mockReset()
    scheduleSelfWriteAwareEditorExternalReload(target, notification, saved[0], {
      content: 'saved version\n'
    })
    mocks.openFiles = edited
    await vi.runAllTimersAsync()
    expect(reloaded.pop()).toEqual(['preview'])
    expect(mocks.markFileChangedOnDisk.mock.calls.map(([, file]) => file.id)).toEqual(['tab-1'])
  })
})
