import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { requestEditorFileSave } from '@/lib/editor/autosave/editor-autosave'
import { saveEditorsBeforeStage } from '@/components/right-sidebar/source-control/commit/git-path-mutation-editor-hold'
import { attachEditorAutosaveController } from '../../autosave/editor-autosave-controller'
import { __clearSelfWriteRegistryForTests } from '@/lib/editor/external-changes/editor-self-write-registry'
import { createEditorStore } from '../../autosave/editor-autosave-controller-test-fixture'
import { overwriteDiskWithTabEdits } from '../../external-changes/ExternalFileChangeBanner'
import { getDiskBaselineSignature } from '../../../../../../shared/file-write/disk-baseline-signature'

import { GUARDED_PATH, openGuardedFile, stubGuardedDisk } from './editor-save-guarded-disk-fixture'

import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'

const mocks = vi.hoisted(() => ({
  getConnectionIdForFile: vi.fn(),
  readRuntimeFileContent: vi.fn()
}))
const storeRef = vi.hoisted((): { current: ReturnType<typeof createEditorStore> | null } => ({
  current: null
}))

vi.mock('@/lib/workspace/ownership/connection-context', () => ({
  getConnectionIdForFile: mocks.getConnectionIdForFile
}))
vi.mock('@/store/index', () => ({ useAppStore: { getState: () => storeRef.current?.getState() } }))
vi.mock('@/lib/files/access/file-owner-runtime-target', () => ({
  getRuntimeTargetForFileOwner: () => ({ kind: 'local' })
}))
vi.mock('@/runtime/files/reads/runtime-file-read-client', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readRuntimeFileContent: mocks.readRuntimeFileContent
}))

const PATH = GUARDED_PATH
const STAGE_SCOPE = {
  worktreeId: 'wt-1',
  worktreePath: '/repo',
  repoTarget: { kind: 'local' },
  connectionId: undefined
} as const

const openFile = openGuardedFile

describe('editor saves guarded by the disk precondition', () => {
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

      expect(await overwriteDiskWithTabEdits(store.getState().openFiles[0], null)).toBe(true)
      expect(disk.files.get(PATH)).toBe('mine')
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

  it('does not let Stage recreate a file deleted since the last status read', async () => {
    const disk = stubGuardedDisk({})
    const store = createEditorStore()
    storeRef.current = store
    openFile(store, { baseline: 'original', draft: 'user edit' })
    store.setState({
      gitStatusByWorktree: { 'wt-1': [{ path: 'file.ts', status: 'modified', area: 'unstaged' }] }
    })

    const cleanup = attachEditorAutosaveController(store)
    try {
      await expect(saveEditorsBeforeStage(STAGE_SCOPE, ['file.ts'])).rejects.toThrow(
        /changed on disk/
      )
      expect(disk.files.has(PATH)).toBe(false)
      expect(store.getState().editorDrafts[PATH]).toBe('user edit')
    } finally {
      cleanup()
    }
  })

  it('lets Stage All write only drafts of listed files that still exist', async () => {
    const disk = stubGuardedDisk({ [PATH]: 'original', '/repo/ignored.ts': 'original' })
    const store = createEditorStore()
    storeRef.current = store
    openFile(store, { baseline: 'original', draft: 'staged edit' })
    for (const filePath of ['/repo/ignored.ts', '/repo/deleted.ts']) {
      openFile(store, { baseline: 'original', draft: 'unrelated edit', filePath })
    }
    store.setState({
      gitStatusByWorktree: {
        'wt-1': [
          { path: 'file.ts', status: 'modified', area: 'unstaged' },
          { path: 'deleted.ts', status: 'deleted', area: 'unstaged' }
        ]
      }
    })

    const cleanup = attachEditorAutosaveController(store)
    try {
      await saveEditorsBeforeStage(STAGE_SCOPE, 'all')
      expect(Object.fromEntries(disk.files)).toEqual({
        [PATH]: 'staged edit',
        '/repo/ignored.ts': 'original'
      })
      expect(store.getState().editorDrafts['/repo/deleted.ts']).toBe('unrelated edit')
    } finally {
      cleanup()
    }
  })

  // Data loss: staging one host's copy of a workspace wrote an unsaved draft to the other host's file.
  it('does not let Stage on one host write a draft of the same workspace on another host', async () => {
    const disk = stubGuardedDisk({ [PATH]: 'original' })
    const store = createEditorStore()
    storeRef.current = store
    store.setState({
      activeWorktreeId: 'wt-1',
      activeWorkspaceExecutionHostId: 'local',
      worktreesByRepo: {
        repo: (['local', 'ssh:box'] as const).map((hostId) =>
          makeWorktree({ id: 'wt-1', repoId: 'repo', path: '/repo', hostId })
        )
      },
      gitStatusByWorktree: { 'wt-1': [{ path: 'file.ts', status: 'modified', area: 'unstaged' }] }
    })
    openFile(store, { baseline: 'original', draft: 'local edit' })

    const cleanup = attachEditorAutosaveController(store)
    try {
      await saveEditorsBeforeStage({ ...STAGE_SCOPE, connectionId: 'box' }, 'all')
      expect(disk.files.get(PATH)).toBe('original')
      await saveEditorsBeforeStage(STAGE_SCOPE, 'all')
      expect(disk.files.get(PATH)).toBe('local edit')
    } finally {
      cleanup()
    }
  })

  // Data loss: the commit left out text typed in the file's own window, without a word.
  it('does not let Stage go on when another window could not save its text of the file', async () => {
    stubGuardedDisk({ [PATH]: 'original' })
    Object.assign(window.api, {
      ownership: {
        listOtherWindowTabs: async () => [
          { windowKey: 'main', isWindowOpen: false, filePath: PATH, fileHostId: 'local' },
          { windowKey: 'tab-3', isWindowOpen: true, filePath: PATH, fileHostId: 'ssh:box' },
          {
            windowKey: 'tab-2',
            isWindowOpen: true,
            filePath: '/repo/.gitignore',
            fileHostId: 'local'
          },
          { windowKey: 'tab-1', isWindowOpen: true, filePath: PATH, fileHostId: 'local' }
        ]
      }
    })
    const store = createEditorStore()
    storeRef.current = store
    store.setState({
      worktreesByRepo: { repo: [makeWorktree({ id: 'wt-1', repoId: 'repo', hostId: 'local' })] },
      gitStatusByWorktree: {
        'wt-1': ['.gitignore', 'file.ts'].map((path) => ({
          path,
          status: 'modified',
          area: 'unstaged'
        }))
      }
    })
    let refuse = true
    const asked: string[] = []
    const otherWindow = new BroadcastChannel('orca:save-editors-before-stage')
    otherWindow.onmessage = ({ data: { id, windowKey, scope, paths } }) => {
      asked.push(`${windowKey} saves ${paths} on ${scope.hostId}`)
      const answer = { kind: 'answer', id, windowKey }
      if (windowKey === 'tab-2') {
        otherWindow.postMessage({ ...answer, savedIgnore: true })
        otherWindow.postMessage(answer)
      } else {
        otherWindow.postMessage({ ...answer, error: refuse ? 'cannot save' : undefined })
      }
    }
    try {
      await expect(saveEditorsBeforeStage(STAGE_SCOPE, 'all')).rejects.toThrow('cannot save')
      expect(asked).toEqual(['tab-2 saves .gitignore on local', 'tab-1 saves file.ts on local'])
      refuse = false
      await expect(saveEditorsBeforeStage(STAGE_SCOPE, 'all')).resolves.toBe(true)
    } finally {
      otherWindow.close()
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
    const store = createEditorStore()
    store.setState({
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
