// @vitest-environment happy-dom
// Regression: keyboard Save writes an empty file when the tab is dirty with no draft (a CSV cell edit cancelled after another program rewrote the file).
import { renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { attachEditorAutosaveController } from '@/components/editor/autosave/editor-autosave-controller'
import { createFakeEditorDisk } from '@/components/editor/autosave/editor-autosave-controller-test-fixture'
import { useEditorCmdSaveRequest } from '@/components/editor/save/commands/useEditorCmdSaveRequest'
import { useEditorPanelSave } from '@/components/editor/save/commands/useEditorPanelSave'
import {
  ORCA_EDITOR_REQUEST_CMD_SAVE_EVENT,
  requestEditorSaveQuiesce
} from '@/lib/editor/autosave/editor-autosave'
import { useAppStore } from '@/store'
import { registerEditorFrameFlush } from '@/store/slices/editor/buffers/editor-pending-flush'
import { makeOpenFile } from '@/store/slices/editor/types/open-file.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { getDiskBaselineSignature } from '#shared/file-write/disk-baseline-signature'

const CSV = '/repo/a.csv'
const WORKTREE = 'repo::/repo'
const ON_DISK = 'name,qty\napple,1\npear,2\n'

afterEach(() => {
  vi.unstubAllGlobals()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it('keeps the text on disk when the dirty tab has no draft', async () => {
  const disk = createFakeEditorDisk({ [CSV]: ON_DISK })
  vi.stubGlobal('api', { fs: disk.fs })
  useAppStore.setState({
    worktreesByRepo: {
      repo: [makeWorktree({ id: WORKTREE, repoId: 'repo', path: '/repo', hostId: 'local' })]
    },
    openFiles: [
      makeOpenFile({ id: CSV, relativePath: 'a.csv', worktreeId: WORKTREE, language: 'csv' })
    ]
  })
  useAppStore.getState().setLastKnownDiskSignature(CSV, getDiskBaselineSignature(ON_DISK))
  const detachController = attachEditorAutosaveController(useAppStore)
  const { openFiles } = useAppStore.getState()
  const hooks = renderHook(() => {
    const { handleSave } = useEditorPanelSave({
      activeFile: openFiles[0],
      openFiles,
      requestRenameForFile: vi.fn()
    })
    useEditorCmdSaveRequest({
      activeFile: openFiles[0],
      openFiles,
      fileContents: {},
      handleSave,
      enabled: true
    })
  })
  /** Sends the save request the window-level Save shortcut dispatches, then waits for any save it started. */
  const requestSave = async (): Promise<void> => {
    window.dispatchEvent(
      new CustomEvent(ORCA_EDITOR_REQUEST_CMD_SAVE_EVENT, { detail: { fileId: CSV } })
    )
    await requestEditorSaveQuiesce({ fileId: CSV })
  }

  // A draft save lands first, so the last assertion cannot pass because the save was refused.
  useAppStore.getState().setEditorDraft(CSV, 'name,qty\nplum,1\n')
  await requestSave()
  expect(disk.files.get(CSV)).toBe('name,qty\nplum,1\n')

  useAppStore.getState().markFileDirty(CSV, true)
  await requestSave()
  expect(disk.files.get(CSV)).toBe('name,qty\nplum,1\n')

  // A frame view hands its text over inside the save queue, so its Save must still be queued.
  const unregisterFrame = registerEditorFrameFlush(CSV, async () => {
    useAppStore.getState().setEditorDraft(CSV, 'name,qty\nkiwi,1\n')
    return true
  })
  await requestSave()
  unregisterFrame()
  expect(disk.files.get(CSV)).toBe('name,qty\nkiwi,1\n')

  // A frame that answers its flush without handing anything over (not ready, read-only) gets no '' written for it.
  const unregisterSilentFrame = registerEditorFrameFlush(CSV, async () => true)
  useAppStore.getState().markFileDirty(CSV, true)
  await requestSave()
  expect(disk.files.get(CSV)).toBe('name,qty\nkiwi,1\n')

  // An empty draft is a hand-over and stays saveable.
  useAppStore.getState().setEditorDraft(CSV, '')
  await requestSave()
  unregisterSilentFrame()
  hooks.unmount()
  detachController()

  expect(disk.files.get(CSV)).toBe('')
})
