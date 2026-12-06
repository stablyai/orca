import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { requestEditorFileSave } from './editor-autosave'
import { attachEditorAutosaveController } from './editor-autosave-controller'
import {
  createEditorStore,
  createFakeEditorDisk,
  stubEditorWindowWithDisk
} from './editor-autosave-controller-test-fixture'

vi.mock('@/lib/workspace/ownership/connection-context', () => ({
  getConnectionIdForFile: () => undefined
}))

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const NOTEBOOK = '/repo/train.ipynb'
// What an oversized notebook that isn't valid JSON holds on disk: the save path must leave it be.
const DISK = '{"cells": ['

it('writes nothing when a notebook with no unsaved edits is saved from anywhere in the app', async () => {
  const disk = stubEditorWindowWithDisk(createFakeEditorDisk({ [NOTEBOOK]: DISK }))
  const store = createEditorStore()
  store.getState().openFile({
    filePath: NOTEBOOK,
    relativePath: 'train.ipynb',
    worktreeId: 'wt-1',
    language: 'notebook',
    mode: 'edit'
  })
  const cleanup = attachEditorAutosaveController(store)
  try {
    // The app's save command, the source-control commit flow and file deletion all save this way.
    await expect(requestEditorFileSave({ fileId: NOTEBOOK })).resolves.toBeUndefined()
    await vi.runAllTimersAsync()
    expect(disk.fs.writeFile).not.toHaveBeenCalled()
    expect(disk.files.get(NOTEBOOK)).toBe(DISK)
    expect(store.getState().editorDrafts[NOTEBOOK]).toBeUndefined()
  } finally {
    cleanup()
  }
})
