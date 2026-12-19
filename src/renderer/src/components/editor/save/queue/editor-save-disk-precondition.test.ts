import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { requestEditorFileSave } from '../../autosave/editor-autosave'
import { attachEditorAutosaveController } from '../../autosave/editor-autosave-controller'
import { __clearSelfWriteRegistryForTests } from '../../external-changes/editor-self-write-registry'
import { createEditorStore } from '../../autosave/editor-autosave-controller-test-fixture'
import { waitForEditorBaselineRestamp } from './editor-save-disk-precondition'
import {
  keepTabEditsOverExternalChange,
  overwriteDiskWithTabEdits
} from '../../external-changes/ExternalFileChangeBanner'
import { getDiskBaselineSignature } from '../../../../../../shared/file-write/disk-baseline-signature'

import { GUARDED_PATH, openGuardedFile, stubGuardedDisk } from './editor-save-guarded-disk-fixture'

import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'

const mocks = vi.hoisted(() => ({
  readRuntimeFileContent: vi.fn()
}))
const storeRef = vi.hoisted((): { current: ReturnType<typeof createEditorStore> | null } => ({
  current: null
}))

vi.mock('@/store/index', () => ({
  useAppStore: {
    getState: () => storeRef.current?.getState(),
    subscribe: (listener: Parameters<ReturnType<typeof createEditorStore>['subscribe']>[0]) =>
      storeRef.current?.subscribe(listener)
  }
}))
vi.mock('@/runtime/files/reads/runtime-file-read-client', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readRuntimeFileContent: mocks.readRuntimeFileContent
}))

const PATH = GUARDED_PATH

const openFile = openGuardedFile

describe('editor saves guarded by the disk precondition', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    __clearSelfWriteRegistryForTests()
  })

  function openSharedFile() {
    const store = createEditorStore()
    store.setState({
      browserTabsByWorktree: {},
      tabsByWorktree: {},
      activeBrowserTabIdByWorktree: {},
      worktreesByRepo: {
        'repo-1': [
          makeWorktree({ id: 'wt-1', repoId: 'repo-1', path: '/repo', hostId: 'local' }),
          makeWorktree({ id: 'wt-2', repoId: 'repo-1', path: '/repo', hostId: 'local' })
        ]
      }
    })
    for (const worktreeId of ['wt-1', 'wt-2']) {
      store.getState().openFile({
        filePath: PATH,
        relativePath: 'file.ts',
        worktreeId,
        language: 'typescript',
        mode: 'edit'
      })
    }
    return store
  }

  it('keeps the new disk baseline for a sibling that outlives the Keep initiator', async () => {
    stubGuardedDisk({ [PATH]: 'newer' })
    const store = openSharedFile()
    storeRef.current = store
    const [initiator, survivor] = store.getState().openFiles
    store.getState().setLastKnownDiskSignature(initiator.id, getDiskBaselineSignature('original'))
    store.getState().setEditorDraft(initiator.id, 'mine')
    store.getState().markFileDirty(initiator.id, true)
    store.getState().setExternalMutation(initiator.id, 'changed')
    mocks.readRuntimeFileContent.mockResolvedValueOnce({ content: 'newer', isBinary: false })
    keepTabEditsOverExternalChange(initiator)
    const pending = waitForEditorBaselineRestamp(survivor.id)
    store.getState().closeFile(initiator.id)
    await pending

    expect(store.getState().openFiles.map((file) => file.id)).toEqual([survivor.id])
    expect(store.getState().editorDrafts[survivor.id]).toBe('mine')
    expect(store.getState().openFiles[0].lastKnownDiskSignature).toBe(
      getDiskBaselineSignature('newer')
    )
  })

  it('keeps the draft if the workspace moves during a Keep read', async () => {
    stubGuardedDisk({ [PATH]: 'mine' })
    const store = openSharedFile()
    storeRef.current = store
    const [file] = store.getState().openFiles
    store.getState().setEditorDraft(file.id, 'mine')
    store.getState().markFileDirty(file.id, true)
    store.getState().setExternalMutation(file.id, 'changed')
    mocks.readRuntimeFileContent.mockResolvedValueOnce({ content: 'mine', isBinary: false })

    keepTabEditsOverExternalChange(file)
    store.setState({
      worktreesByRepo: {
        'repo-1': [makeWorktree({ id: 'wt-1', repoId: 'repo-1', path: '/other', hostId: 'local' })]
      }
    })
    await waitForEditorBaselineRestamp(file.id)

    expect(store.getState().editorDrafts[file.id]).toBe('mine')
    expect(store.getState().openFiles[0].isDirty).toBe(true)
  })

  it('keeps a draft that matches a superseded Keep read but not the current disk', async () => {
    stubGuardedDisk({ [PATH]: 'newer' })
    const store = createEditorStore()
    storeRef.current = store
    openFile(store, { baseline: 'original', draft: 'mine' })
    let release = (): void => undefined
    const first = new Promise<void>((resolve) => {
      release = resolve
    })
    mocks.readRuntimeFileContent
      .mockResolvedValueOnce(first.then(() => ({ content: 'mine', isBinary: false })))
      .mockResolvedValueOnce({ content: 'newer', isBinary: false })

    const keep = (): void => {
      store.getState().setExternalMutation(PATH, 'changed')
      keepTabEditsOverExternalChange(store.getState().openFiles[0])
    }
    keep()
    const earlier = waitForEditorBaselineRestamp(PATH)
    keep()
    await waitForEditorBaselineRestamp(PATH)
    release()
    await earlier

    expect(store.getState().editorDrafts[PATH]).toBe('mine')
    expect(store.getState().openFiles[0].isDirty).toBe(true)
    expect(store.getState().openFiles[0].lastKnownDiskSignature).toBe(
      getDiskBaselineSignature('newer')
    )
  })

  it('does not discard a new draft after a clean tab closes and reopens with the same ID', async () => {
    stubGuardedDisk({ [PATH]: 'newer' })
    const store = createEditorStore()
    storeRef.current = store
    store.setState({
      browserTabsByWorktree: {},
      tabsByWorktree: {},
      activeBrowserTabIdByWorktree: {}
    })
    openFile(store, { baseline: 'original', draft: 'original' })
    store.getState().markFileDirty(PATH, false)
    store.getState().setExternalMutation(PATH, 'changed')
    mocks.readRuntimeFileContent.mockResolvedValueOnce({ content: 'mine', isBinary: false })
    keepTabEditsOverExternalChange(store.getState().openFiles[0])
    const pending = waitForEditorBaselineRestamp(PATH)
    store.getState().closeFile(PATH)
    expect(store.getState().openFiles).toHaveLength(0)
    openFile(store, { baseline: 'newer', draft: 'mine' })
    await pending

    expect(store.getState().editorDrafts[PATH]).toBe('mine')
    expect(store.getState().openFiles[0].isDirty).toBe(true)
    expect(store.getState().openFiles[0].lastKnownDiskSignature).toBe(
      getDiskBaselineSignature('newer')
    )
  })

  // Why: a granted host path must never become a write of this computer's same path.
  it('refuses to save a host-granted tab whose owner resolves to this computer', async () => {
    const disk = stubGuardedDisk({ [PATH]: 'original' })
    const store = createEditorStore()
    storeRef.current = store
    openFile(store, { baseline: 'original', draft: 'user edit' })
    store.getState().openFile({
      filePath: PATH,
      relativePath: PATH,
      worktreeId: 'wt-1',
      language: 'typescript',
      mode: 'edit',
      terminalArtifactGrantId: 'g-1'
    })

    const cleanup = attachEditorAutosaveController(store)
    try {
      await expect(requestEditorFileSave({ fileId: PATH })).rejects.toThrow(/no longer this tab/)
      expect(disk.writeFile).not.toHaveBeenCalled()
      expect(disk.files.get(PATH)).toBe('original')
    } finally {
      cleanup()
    }
  })

  it('refuses a save with no known disk version instead of writing unchecked', async () => {
    const disk = stubGuardedDisk({ [PATH]: 'someone else' })
    const store = createEditorStore()
    storeRef.current = store
    openFile(store, { draft: 'mine' })

    const cleanup = attachEditorAutosaveController(store)
    try {
      await expect(requestEditorFileSave({ fileId: PATH })).rejects.toThrow(/changed on disk/)
      await vi.advanceTimersByTimeAsync(1500)

      expect(disk.writeFile).not.toHaveBeenCalled()
      expect(disk.files.get(PATH)).toBe('someone else')
      expect(store.getState().openFiles[0]?.externalMutation).toBe('changed')

      expect(await overwriteDiskWithTabEdits(store.getState().openFiles[0])).toBe(true)
      expect(disk.files.get(PATH)).toBe('mine')
    } finally {
      cleanup()
    }
  })

  it('raises the banner when a save of a clean tab is refused', async () => {
    const disk = stubGuardedDisk({ [PATH]: 'agent rewrite' })
    const store = createEditorStore()
    openFile(store, { baseline: 'original', draft: 'unused' })
    store.getState().clearEditorDraft(PATH)
    store.getState().markFileDirty(PATH, false)

    const cleanup = attachEditorAutosaveController(store)
    try {
      // Clean-tab fallback saves, such as Markdown whitespace normalization, still require a matching baseline.
      await expect(
        requestEditorFileSave({ fileId: PATH, fallbackContent: 'original' })
      ).rejects.toThrow(/changed on disk/)
      expect(disk.files.get(PATH)).toBe('agent rewrite')
      expect(store.getState().openFiles[0]?.isDirty).toBe(false)
      expect(store.getState().openFiles[0]?.externalMutation).toBe('changed')
    } finally {
      cleanup()
    }
  })

  it('does not let autosave recreate a file deleted behind the editor', async () => {
    const disk = stubGuardedDisk({})
    const store = createEditorStore()
    openFile(store, { baseline: 'original', draft: 'user edit' })

    const cleanup = attachEditorAutosaveController(store)
    try {
      await vi.advanceTimersByTimeAsync(1500)
      expect(disk.files.has(PATH)).toBe(false)
      expect(store.getState().openFiles[0]?.externalMutation).toBe('deleted')

      await requestEditorFileSave({ fileId: PATH })
      expect(disk.files.get(PATH)).toBe('user edit')
    } finally {
      cleanup()
    }
  })

  it('moves the one model baseline for a sibling typing during the save, so it saves next', async () => {
    let release = (): void => undefined
    let released = false
    const held = new Promise<void>((resolve) => {
      release = () => {
        released = true
        resolve()
      }
    })
    const disk = stubGuardedDisk({ [PATH]: 'A' }, () => (released ? Promise.resolve() : held))
    const store = openSharedFile()
    const [saver, typer] = store.getState().openFiles
    for (const tab of [saver, typer]) {
      store.getState().setLastKnownDiskSignature(tab.id, getDiskBaselineSignature('A'))
    }
    store.getState().setEditorDraft(saver.id, 'X')
    store.getState().markFileDirty(saver.id, true)

    const cleanup = attachEditorAutosaveController(store)
    try {
      const save = requestEditorFileSave({ fileId: saver.id })
      for (let tick = 0; tick < 20 && disk.writeFile.mock.calls.length === 0; tick += 1) {
        await vi.advanceTimersByTimeAsync(0)
      }
      store.getState().setEditorDraft(typer.id, 'X and more')
      store.getState().markFileDirty(typer.id, true)
      release()
      await save

      await requestEditorFileSave({ fileId: typer.id })
      expect(disk.files.get(PATH)).toBe('X and more')
      expect(store.getState().openFiles.every((tab) => tab.externalMutation === undefined)).toBe(
        true
      )
    } finally {
      cleanup()
    }
  })
})
