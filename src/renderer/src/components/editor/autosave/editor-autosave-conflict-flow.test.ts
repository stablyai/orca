import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ORCA_EDITOR_EXTERNAL_FILE_CHANGE_EVENT,
  requestEditorFileSave
} from '@/lib/editor/autosave/editor-autosave'
import { CSV_PAGED_PREVIEW_BYTES } from '@/lib/editor/csv/csv-file-limits'
import { CsvPreviewError } from '@/lib/editor/csv/csv-preview-error'
import { parseCsvTextDocument } from '@/lib/editor/csv/csv-text-document'
import { editorBufferIdOfView } from '@/store/slices/editor/buffers/editor-buffer-views'
import {
  getInFlightEditorSaveContent,
  notifyPendingEditorAutosaveChange,
  registerPendingEditorFlush
} from '@/store/slices/editor/buffers/editor-pending-flush'
import {
  cancelCsvCellEdit,
  isCsvSessionAlignedToDocument,
  pendingCsvCellEdit,
  preserveCellOfChangedFile,
  stageCsvCellEdit
} from '../csv/editing/useCsvPendingCell'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { attachEditorAutosaveController } from './editor-autosave-controller'
import {
  __clearSelfWriteRegistryForTests,
  recordSelfWrite
} from '@/lib/editor/external-changes/editor-self-write-registry'
import {
  createEditorStore,
  createFakeEditorDisk,
  stubEditorWindow,
  stubEditorWindowWithDisk,
  withLoadedBaselines
} from './editor-autosave-controller-test-fixture'
import { getDiskBaselineSignature } from '#shared/file-write/disk-baseline-signature'
import { getDefaultSettings } from '#shared/orca-profiles/constants'

const mocks = vi.hoisted(() => ({
  getConnectionIdForFile: vi.fn()
}))

vi.mock('@/lib/workspace/ownership/connection-context', () => ({
  getConnectionIdForFile: mocks.getConnectionIdForFile
}))

function openDirtyFile(store: ReturnType<typeof createEditorStore>, draft = 'unsaved edit'): void {
  store.getState().openFile({
    filePath: '/repo/file.ts',
    relativePath: 'file.ts',
    worktreeId: 'wt-1',
    language: 'typescript',
    mode: 'edit'
  })
  store.getState().setEditorDraft('/repo/file.ts', draft)
  store.getState().markFileDirty('/repo/file.ts', true)
}

function dispatchExternalChange(): void {
  window.dispatchEvent(
    new CustomEvent(ORCA_EDITOR_EXTERNAL_FILE_CHANGE_EVENT, {
      detail: { worktreeId: 'wt-1', worktreePath: '/repo', relativePath: 'file.ts' }
    })
  )
}

describe('editor autosave changed-on-disk conflict flow', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    mocks.getConnectionIdForFile.mockReset()
    mocks.getConnectionIdForFile.mockReturnValue(undefined)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    __clearSelfWriteRegistryForTests()
  })

  it('does not backstop-mark a dirty tab for the echo of its own save', () => {
    stubEditorWindow()
    const store = createEditorStore()
    openDirtyFile(store, 'typed during save')
    // Combined-diff notifications bypass watcher echo checks; a fresh self-write stamp identifies the controller’s own save.
    recordSelfWrite('/repo/file.ts', 'orca save')

    const cleanup = attachEditorAutosaveController(withLoadedBaselines(store))
    try {
      dispatchExternalChange()

      const file = store.getState().openFiles[0]
      expect(file?.externalMutation).toBeUndefined()
      expect(file?.isDirty).toBe(true)
      expect(store.getState().editorDrafts['/repo/file.ts']).toBe('typed during save')
    } finally {
      cleanup()
    }
  })

  // A custom editor's Cmd+S reaches this same explicit save after flushing its frame.
  it('refuses an explicit save while the banner shows, keeping the edits and the disk', async () => {
    const fakeDisk = stubEditorWindowWithDisk(
      createFakeEditorDisk({ '/repo/file.ts': 'agent write' })
    )
    const store = createEditorStore()
    openDirtyFile(store, 'user stroke')
    store.getState().setLastKnownDiskSignature('/repo/file.ts', getDiskBaselineSignature('base'))
    store.getState().setExternalMutation('/repo/file.ts', 'changed')
    const cleanup = attachEditorAutosaveController(store)
    try {
      await expect(requestEditorFileSave({ fileId: '/repo/file.ts' })).rejects.toThrow(
        'changed on disk'
      )
      expect(fakeDisk.files.get('/repo/file.ts')).toBe('agent write')
      expect(store.getState().editorDrafts['/repo/file.ts']).toBe('user stroke')
      expect(store.getState().openFiles[0]).toMatchObject({
        isDirty: true,
        externalMutation: 'changed'
      })
    } finally {
      cleanup()
    }
  })

  it('keeps the text of a CSV cell, and the newer file, when another program changed its row', async () => {
    const csvPath = '/repo/fruit.csv'
    const disk = stubEditorWindowWithDisk(createFakeEditorDisk({ [csvPath]: 'a,b\n1,agent' }))
    useAppStore.setState({
      worktreesByRepo: {
        'repo-1': [makeWorktree({ id: 'wt-1', repoId: 'repo-1', hostId: 'local', path: '/repo' })]
      },
      openFiles: [
        {
          id: csvPath,
          filePath: csvPath,
          relativePath: 'fruit.csv',
          worktreeId: 'wt-1',
          language: 'plaintext',
          mode: 'edit',
          isDirty: true,
          lastKnownDiskSignature: getDiskBaselineSignature('a,b\n1,agent')
        }
      ]
    })
    const typedIn = parseCsvTextDocument('a,b\n1,2', ',', csvPath)
    const cleanup = attachEditorAutosaveController(useAppStore)
    try {
      preserveCellOfChangedFile(
        csvPath,
        {
          position: { row: 1, column: 1 },
          sourceRow: 1,
          source: typedIn.source,
          baseValue: '2',
          originSource: typedIn.source,
          wasDirty: false,
          value: '2 typed'
        },
        typedIn,
        (content) => useAppStore.getState().setEditorDraft(csvPath, content)
      )
      await expect(requestEditorFileSave({ fileId: csvPath })).rejects.toThrow('changed on disk')
      expect(useAppStore.getState().editorDrafts[csvPath]).toBe('a,b\n1,2 typed')
      expect(useAppStore.getState().openFiles[0]?.externalMutation).toBe('changed')
      expect(disk.files.get(csvPath)).toBe('a,b\n1,agent')
    } finally {
      cleanup()
      useAppStore.setState(useAppStore.getInitialState(), true)
    }
  })

  it('autosaves a pending CSV cell edit after switching to another app without closing it, and cancels if focus returns early', async () => {
    const csvPath = '/repo/data.csv'
    const disk = stubEditorWindowWithDisk(createFakeEditorDisk({ [csvPath]: 'a,b\n1,2' }))
    const store = createEditorStore()
    store.getState().openFile({
      filePath: csvPath,
      relativePath: 'data.csv',
      worktreeId: 'wt-1',
      language: 'plaintext',
      mode: 'edit'
    })
    store.getState().markFileDirty(csvPath, true)

    let appSwitched = false
    const doc = parseCsvTextDocument('a,b\n1,2', ',', csvPath)
    let session = {
      position: { row: 1, column: 1 },
      sourceRow: 1,
      source: doc.source,
      baseValue: '2',
      originSource: doc.source,
      wasDirty: false,
      value: '99'
    }
    const commit = vi.fn()
    const onContentChange = (content: string): void => {
      store.getState().setEditorDraft(csvPath, content)
      store.getState().markFileDirty(csvPath, true)
    }
    const unregister = registerPendingEditorFlush(
      csvPath,
      commit,
      () => pendingCsvCellEdit(doc, session) !== null,
      undefined,
      {
        flush: () => {
          if (!appSwitched) {
            return
          }
          stageCsvCellEdit({
            document: doc,
            currentSource: doc.source,
            draft: session,
            onContentChange,
            onStructureChange: () => undefined,
            onSelectionSource: () => {},
            onSessionChange: (next) => {
              session = next
            },
            isFileDirty: () => store.getState().openFiles[0]?.isDirty === true,
            fail: () => {},
            clearError: () => {}
          })
        },
        hasChange: () => appSwitched && pendingCsvCellEdit(doc, session) !== null
      }
    )
    const cleanup = attachEditorAutosaveController(withLoadedBaselines(store, disk))
    try {
      // While focused in Orca, an open uncommitted CSV cell is left alone.
      await vi.advanceTimersByTimeAsync(2000)
      expect(disk.files.get(csvPath)).toBe('a,b\n1,2')
      expect(commit).not.toHaveBeenCalled()

      // Switching away and returning before the autosave delay cancels the save.
      appSwitched = true
      notifyPendingEditorAutosaveChange()
      await vi.advanceTimersByTimeAsync(500)
      appSwitched = false
      notifyPendingEditorAutosaveChange()
      await vi.advanceTimersByTimeAsync(2000)
      expect(disk.files.get(csvPath)).toBe('a,b\n1,2')

      // Staying in another app past the delay stages and writes the edited cell without closing it.
      appSwitched = true
      notifyPendingEditorAutosaveChange()
      await vi.advanceTimersByTimeAsync(1100)
      expect(commit).not.toHaveBeenCalled()
      expect(disk.files.get(csvPath)).toBe('a,b\n1,99')
      expect(store.getState().openFiles[0]?.isDirty).toBe(false)
      expect(store.getState().editorDrafts[csvPath]).toBeUndefined()
      // Even before React re-renders `doc`, the staged session stays aligned and reports no unstaged change.
      expect(isCsvSessionAlignedToDocument(session, doc.source)).toBe(true)
      expect(pendingCsvCellEdit(doc, session)).toBeNull()
      expect(pendingCsvCellEdit(doc, { ...session, value: '990' })).toEqual({
        row: 1,
        column: 1,
        value: '990'
      })

      // Returning and pressing Escape (even before `doc` re-renders) restores originSource and autosaves it back.
      appSwitched = false
      notifyPendingEditorAutosaveChange()
      cancelCsvCellEdit({
        previous: session,
        documentSource: doc.source,
        onContentChange,
        onRowsRestore: () => {},
        onSelectionSource: () => {}
      })
      await vi.advanceTimersByTimeAsync(1100)
      expect(disk.files.get(csvPath)).toBe('a,b\n1,2')
      expect(store.getState().openFiles[0]?.isDirty).toBe(false)
    } finally {
      unregister()
      cleanup()
    }
  })

  it('never writes an empty file if pending CSV autosave staging skips or fails, and respects disabled/suspended autosave', async () => {
    const csvPath = '/repo/guarded.csv'
    const disk = stubEditorWindowWithDisk(createFakeEditorDisk({ [csvPath]: 'a,b\n1,2' }))
    const store = createEditorStore()
    store.getState().openFile({
      filePath: csvPath,
      relativePath: 'guarded.csv',
      worktreeId: 'wt-1',
      language: 'plaintext',
      mode: 'edit'
    })
    store.getState().markFileDirty(csvPath, true)

    const unregister = registerPendingEditorFlush(csvPath, vi.fn(), () => true, undefined, {
      flush: () => {},
      hasChange: () => true
    })
    const cleanup = attachEditorAutosaveController(withLoadedBaselines(store, disk))
    try {
      // Staging leaves editorDrafts undefined (e.g. size-limit error): must NOT write empty fallback.
      await vi.advanceTimersByTimeAsync(1100)
      expect(disk.fs.writeFile).not.toHaveBeenCalled()
      expect(disk.files.get(csvPath)).toBe('a,b\n1,2')

      // Autosave OFF must not write.
      store.setState({
        settings: {
          ...getDefaultSettings('/home'),
          editorAutoSave: false,
          editorAutoSaveDelayMs: 1000
        }
      })
      notifyPendingEditorAutosaveChange()
      await vi.advanceTimersByTimeAsync(1100)
      expect(disk.fs.writeFile).not.toHaveBeenCalled()

      // Suspended autosave (external conflict) must not write.
      store.setState({
        settings: {
          ...getDefaultSettings('/home'),
          editorAutoSave: true,
          editorAutoSaveDelayMs: 1000
        }
      })
      store.getState().setExternalMutation(csvPath, 'changed')
      notifyPendingEditorAutosaveChange()
      await vi.advanceTimersByTimeAsync(1100)
      expect(disk.fs.writeFile).not.toHaveBeenCalled()
    } finally {
      unregister()
      cleanup()
    }
  })

  it('autosaves a pending CSV cell on app switch when an earlier committed draft timer is running, and tracks in-flight writes', async () => {
    const csvPath = '/repo/prior-draft.csv'
    const disk = stubEditorWindowWithDisk(createFakeEditorDisk({ [csvPath]: 'a,b\n1,2' }))
    const writeGate = Promise.withResolvers<void>()
    disk.fs.writeFile.mockImplementationOnce(
      async ({ filePath, content }: { filePath: string; content: string }) => {
        await writeGate.promise
        disk.files.set(filePath, content)
        return { ok: true }
      }
    )
    const store = createEditorStore()
    store.getState().openFile({
      filePath: csvPath,
      relativePath: 'prior-draft.csv',
      worktreeId: 'wt-1',
      language: 'plaintext',
      mode: 'edit'
    })
    store.getState().setEditorDraft(csvPath, 'a,b\n10,2')
    store.getState().markFileDirty(csvPath, true)

    let appSwitched = false
    const doc = parseCsvTextDocument('a,b\n10,2', ',', csvPath)
    let session = {
      position: { row: 1, column: 1 },
      sourceRow: 1,
      source: doc.source,
      baseValue: '2',
      originSource: doc.source,
      wasDirty: true,
      value: '99'
    }
    const unregister = registerPendingEditorFlush(
      csvPath,
      vi.fn(),
      () => pendingCsvCellEdit(doc, session) !== null,
      undefined,
      {
        flush: () => {
          if (!appSwitched) {
            return
          }
          stageCsvCellEdit({
            document: doc,
            currentSource: doc.source,
            draft: session,
            onContentChange: (content) => {
              store.getState().setEditorDraft(csvPath, content)
              store.getState().markFileDirty(csvPath, true)
            },
            onStructureChange: () => undefined,
            onSelectionSource: () => {},
            onSessionChange: (next) => {
              session = next
            },
            isFileDirty: () => store.getState().openFiles[0]?.isDirty === true,
            fail: () => {},
            clearError: () => {}
          })
        },
        hasChange: () => appSwitched && pendingCsvCellEdit(doc, session) !== null
      }
    )
    const cleanup = attachEditorAutosaveController(withLoadedBaselines(store, disk))
    try {
      // Switch to another app halfway through the earlier committed draft's timer: timer resets to include pending cell.
      await vi.advanceTimersByTimeAsync(500)
      appSwitched = true
      notifyPendingEditorAutosaveChange()
      await vi.advanceTimersByTimeAsync(600)
      expect(disk.fs.writeFile).not.toHaveBeenCalled()

      // Past the reset delay, the staged edit begins writing and is visible as in-flight content.
      await vi.advanceTimersByTimeAsync(500)
      const recordId = editorBufferIdOfView(store.getState(), csvPath)
      expect(getInFlightEditorSaveContent(recordId)).toBe('a,b\n10,99')

      // Even if the user reverts while the write is in flight, keeping the draft causes autosave to write the revert next.
      store.getState().setEditorDraft(csvPath, 'a,b\n10,2')
      store.getState().markFileDirty(csvPath, true)
      writeGate.resolve()
      await vi.advanceTimersByTimeAsync(1100)
      expect(getInFlightEditorSaveContent(recordId)).toBeUndefined()
      expect(disk.files.get(csvPath)).toBe('a,b\n10,2')
      expect(store.getState().openFiles[0]?.isDirty).toBe(false)
    } finally {
      unregister()
      cleanup()
    }
  })

  it('surfaces table-edit limit errors when an open CSV cell fails autosave on app switch, and clears the error once a smaller edit stages', async () => {
    const csvPath = '/repo/near-limit.csv'
    const half = 'x'.repeat(524_280)
    const initial = `a,b\n${half},1\n${half},2`
    expect(initial.length).toBeLessThan(CSV_PAGED_PREVIEW_BYTES)
    const disk = stubEditorWindowWithDisk(createFakeEditorDisk({ [csvPath]: initial }))
    const store = createEditorStore()
    store.getState().openFile({
      filePath: csvPath,
      relativePath: 'near-limit.csv',
      worktreeId: 'wt-1',
      language: 'plaintext',
      mode: 'edit'
    })
    store.getState().markFileDirty(csvPath, true)

    let appSwitched = false
    let error: unknown = null
    const doc = parseCsvTextDocument(initial, ',', csvPath)
    let session = {
      position: { row: 2, column: 1 },
      sourceRow: 2,
      source: doc.source,
      baseValue: '2',
      originSource: doc.source,
      wasDirty: false,
      value: '22222222'
    }
    const unregister = registerPendingEditorFlush(
      csvPath,
      vi.fn(),
      () => pendingCsvCellEdit(doc, session) !== null,
      undefined,
      {
        flush: () => {
          if (!appSwitched) {
            return
          }
          const outcome = stageCsvCellEdit({
            document: doc,
            currentSource: doc.source,
            draft: session,
            onContentChange: (content) => {
              store.getState().setEditorDraft(csvPath, content)
              store.getState().markFileDirty(csvPath, true)
            },
            onStructureChange: () => undefined,
            onSelectionSource: () => {},
            onSessionChange: (next) => {
              session = next
            },
            isFileDirty: () => store.getState().openFiles[0]?.isDirty === true,
            fail: (reason) => {
              error = reason
            },
            clearError: () => {
              error = null
            }
          })
          if (outcome === 'failed') {
            appSwitched = false
          }
        },
        hasChange: () => appSwitched && pendingCsvCellEdit(doc, session) !== null
      }
    )
    const cleanup = attachEditorAutosaveController(withLoadedBaselines(store, disk))
    try {
      // Crossing the 1 MiB table-edit limit on app switch reports table-edit-budget without closing the cell or writing disk.
      appSwitched = true
      notifyPendingEditorAutosaveChange()
      await vi.advanceTimersByTimeAsync(1100)
      expect(error).toBeInstanceOf(CsvPreviewError)
      expect(error).toMatchObject({ code: 'table-edit-budget' })
      expect(disk.fs.writeFile).not.toHaveBeenCalled()
      expect(disk.files.get(csvPath)).toBe(initial)
      expect(store.getState().openFiles[0]?.isDirty).toBe(true)
      expect(session.value).toBe('22222222')

      // Shortening the open cell back under 1 MiB and switching apps again stages, clears the error, and autosaves.
      session = { ...session, value: '3' }
      appSwitched = true
      notifyPendingEditorAutosaveChange()
      await vi.advanceTimersByTimeAsync(1100)
      expect(error).toBeNull()
      expect(disk.files.get(csvPath)).toBe(`a,b\n${half},1\n${half},3`)
      expect(store.getState().openFiles[0]?.isDirty).toBe(false)
    } finally {
      unregister()
      cleanup()
    }
  })

  it('surfaces record-too-large when an oversized open cell fails beside an earlier committed draft, and reports edit-conflict on a reloaded document', async () => {
    const csvPath = '/repo/prior-and-oversized.csv'
    const disk = stubEditorWindowWithDisk(createFakeEditorDisk({ [csvPath]: 'a,b\n1,2' }))
    const store = createEditorStore()
    store.getState().openFile({
      filePath: csvPath,
      relativePath: 'prior-and-oversized.csv',
      worktreeId: 'wt-1',
      language: 'plaintext',
      mode: 'edit'
    })
    store.getState().setEditorDraft(csvPath, 'a,b\n10,2')
    store.getState().markFileDirty(csvPath, true)

    let appSwitched = false
    let error: unknown = null
    const doc = parseCsvTextDocument('a,b\n10,2', ',', csvPath)
    const oversizedValue = 'z'.repeat(CSV_PAGED_PREVIEW_BYTES + 1)
    let session = {
      position: { row: 1, column: 1 },
      sourceRow: 1,
      source: doc.source,
      baseValue: '2',
      originSource: doc.source,
      wasDirty: true,
      value: oversizedValue
    }
    const unregister = registerPendingEditorFlush(
      csvPath,
      vi.fn(),
      () => pendingCsvCellEdit(doc, session) !== null,
      undefined,
      {
        flush: () => {
          if (!appSwitched) {
            return
          }
          const outcome = stageCsvCellEdit({
            document: doc,
            currentSource: doc.source,
            draft: session,
            onContentChange: (content) => {
              store.getState().setEditorDraft(csvPath, content)
              store.getState().markFileDirty(csvPath, true)
            },
            onStructureChange: () => undefined,
            onSelectionSource: () => {},
            onSessionChange: (next) => {
              session = next
            },
            isFileDirty: () => store.getState().openFiles[0]?.isDirty === true,
            fail: (reason) => {
              error = reason
            },
            clearError: () => {
              error = null
            }
          })
          if (outcome === 'failed') {
            appSwitched = false
          }
        },
        hasChange: () => appSwitched && pendingCsvCellEdit(doc, session) !== null
      }
    )
    const cleanup = attachEditorAutosaveController(withLoadedBaselines(store, disk))
    try {
      appSwitched = true
      notifyPendingEditorAutosaveChange()
      await vi.advanceTimersByTimeAsync(1100)
      expect(error).toBeInstanceOf(CsvPreviewError)
      expect(error).toMatchObject({ code: 'record-too-large' })
      // The earlier committed draft is persisted while the tab stays dirty for the un-staged open cell.
      expect(disk.files.get(csvPath)).toBe('a,b\n10,2')
      expect(store.getState().openFiles[0]?.isDirty).toBe(true)
      expect(session.value).toBe(oversizedValue)
    } finally {
      unregister()
      cleanup()
    }

    // A reloaded document underneath an edited open cell reports edit-conflict instead of silently skipping.
    let conflictError: unknown = null
    const reloadedDoc = parseCsvTextDocument('a,b\n1,3', ',', csvPath)
    const staleOutcome = stageCsvCellEdit({
      document: reloadedDoc,
      currentSource: reloadedDoc.source,
      draft: {
        position: { row: 1, column: 1 },
        sourceRow: 1,
        source: 'a,b\n1,2',
        baseValue: '2',
        originSource: 'a,b\n1,2',
        wasDirty: false,
        value: '99'
      },
      onContentChange: () => {},
      onStructureChange: () => undefined,
      onSelectionSource: () => {},
      onSessionChange: () => {},
      isFileDirty: () => true,
      fail: (reason) => {
        conflictError = reason
      },
      clearError: () => {
        conflictError = null
      }
    })
    expect(staleOutcome).toBe('failed')
    expect(conflictError).toBeInstanceOf(CsvPreviewError)
    expect(conflictError).toMatchObject({ code: 'edit-conflict' })
  })
})
