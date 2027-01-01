// @vitest-environment happy-dom

// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { remapOpenEditorTabsForPathChange } from './remap-open-editor-tabs-for-path-change'
import {
  drawTabsFromMain,
  type TabsDrawnFromMain
} from '@/store/slices/tabs/tabs-drawn-from-main.test-fixture'
import {
  editorMoveOwnerFromContext,
  type EditorMoveOwner
} from '@/lib/editor/file-operations/open-editor-move-owner'
import { attachEditorAutosaveController } from '@/components/editor/autosave/editor-autosave-controller'
import { createFakeEditorDisk } from '@/components/editor/autosave/editor-autosave-controller-test-fixture'
import { attemptEditorFileSave } from '@/components/editor/save/commands/editor-file-save-attempt'
import { buildWorkspaceSessionPayload } from '@/lib/workspace/persistence/workspace-session'
import { loadMainLayoutModel } from '@/runtime/workspace-layout/testing/main-loaded-layout-frames.test-fixture'
import { layoutApplyTestTransport } from '@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture'
import { provideServerLayoutApplyRoutes } from '@/runtime/workspace-layout/server/server-layout-apply-routes'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { clearRuntimeCompatibilityCache } from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { getDiskBaselineSignature } from '#shared/file-write/disk-baseline-signature'
import { renameFileOnDisk } from './rename-file'
import { registerEditorFrameFlush } from '@/store/slices/editor/buffers/editor-pending-flush'

// Switch on: main renames the tabs, and its frame rekeys the content (T1 transport, apply mode).
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeRpcClientWithLayoutApply(await importOriginal())
)
vi.mock('@/runtime/workspace-layout/frames/runtime-layout-client', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeLayoutClientWithTestFrames(await importOriginal())
)

let main: TabsDrawnFromMain

/** The remap once every open is drawn, then main's answer and the frame that carries it. */
async function remap(
  args: Parameters<typeof remapOpenEditorTabsForPathChange>[0]
): Promise<ReturnType<typeof remapOpenEditorTabsForPathChange>> {
  await main.settle()
  const result = remapOpenEditorTabsForPathChange(args)
  await main.settle()
  return result
}

function localMoveOwner(worktreeId: string | undefined): EditorMoveOwner {
  return editorMoveOwnerFromContext({ target: { kind: 'local' } }, worktreeId)
}

describe('remapOpenEditorTabsForPathChange', () => {
  beforeEach(async () => {
    useAppStore.setState(useAppStore.getInitialState(), true)
    main = await drawTabsFromMain(useAppStore)
  })

  afterEach(() => main.close())

  it('moves only the renaming host’s editor of a same-id twin, with its draft and preview', async () => {
    const state = useAppStore.getState()
    const worktreeId = 'wt-1'
    const worktreePath = '/repo'
    const oldPath = '/repo/docs/readme.md'
    const newPath = '/repo/notes/readme.md'
    useAppStore.setState({
      settings: { activeRuntimeEnvironmentId: 'env-active' } as NonNullable<
        ReturnType<typeof useAppStore.getState>['settings']
      >
    })

    state.openFile(
      {
        filePath: oldPath,
        relativePath: 'docs/readme.md',
        worktreeId,
        runtimeEnvironmentId: null,
        language: 'markdown',
        mode: 'edit'
      },
      { suppressActiveRuntimeFallback: true }
    )
    const localEditId = useAppStore.getState().openFiles[0]?.id
    expect(localEditId).toBeTruthy()
    state.setEditorDraft(localEditId!, 'local draft')
    state.markFileDirty(localEditId!, true)

    state.openFile({
      filePath: oldPath,
      relativePath: 'docs/readme.md',
      worktreeId,
      runtimeEnvironmentId: 'env-remote',
      language: 'markdown',
      mode: 'edit'
    })
    const remoteEdit = useAppStore
      .getState()
      .openFiles.find((file) => file.mode === 'edit' && file.runtimeEnvironmentId === 'env-remote')
    expect(remoteEdit).toBeTruthy()
    state.setEditorDraft(remoteEdit!.id, 'remote draft')
    state.markFileDirty(remoteEdit!.id, true)

    state.openMarkdownPreview(
      {
        filePath: oldPath,
        relativePath: 'docs/readme.md',
        worktreeId,
        runtimeEnvironmentId: 'env-remote',
        language: 'markdown'
      },
      { anchor: 'heading', sourceFileId: remoteEdit!.id }
    )

    await remap({
      fromPath: '/repo/docs',
      toPath: '/repo/notes',
      worktreePath,
      worktreeId,
      owner: editorMoveOwnerFromContext(
        {
          target: { kind: 'environment', environmentId: 'env-remote' },
          expectedExecutionHostId: 'local'
        },
        worktreeId
      )
    })

    const nextState = useAppStore.getState()
    const remoteRemapped = nextState.openFiles.find(
      (file) =>
        file.filePath === newPath &&
        file.mode === 'edit' &&
        file.runtimeEnvironmentId === 'env-remote'
    )
    expect(remoteRemapped).toMatchObject({ relativePath: 'notes/readme.md', isDirty: true })
    expect(nextState.editorDrafts[remoteRemapped!.id]).toBe('remote draft')
    expect(nextState.editorDrafts[remoteEdit!.id]).toBeUndefined()
    expect(
      nextState.openFiles.find(
        (file) => file.mode === 'markdown-preview' && file.runtimeEnvironmentId === 'env-remote'
      )
    ).toMatchObject({
      filePath: newPath,
      relativePath: 'notes/readme.md',
      markdownPreviewAnchor: 'heading',
      markdownPreviewSourceFileId: remoteRemapped!.id
    })
    // The local twin's file never moved, so its tab and unsaved draft stay where they were.
    const local = nextState.openFiles.find((file) => file.id === localEditId)
    expect(local).toMatchObject({ filePath: oldPath, isDirty: true, runtimeEnvironmentId: null })
    expect(nextState.editorDrafts[localEditId!]).toBe('local draft')
  })

  it('rebuilds the moved path across WSL UNC aliases without fabricating segments', async () => {
    // WSL UNC aliases match despite different lengths; reconstruct by segments, never raw fromPath.length slices.
    const state = useAppStore.getState()
    state.openFile(
      {
        filePath: '\\\\wsl.localhost\\ubuntu\\repo\\src\\a.ts',
        relativePath: 'src\\a.ts',
        worktreeId: 'wt-1',
        language: 'typescript',
        mode: 'edit'
      },
      { suppressActiveRuntimeFallback: true }
    )
    const id = useAppStore.getState().openFiles[0]!.id
    state.setEditorDraft(id, 'wsl draft')
    state.markFileDirty(id, true)

    const result = await remap({
      fromPath: '\\\\wsl$\\Ubuntu\\repo\\src',
      toPath: '\\\\wsl$\\Ubuntu\\repo\\dst',
      worktreePath: '\\\\wsl$\\Ubuntu\\repo',
      worktreeId: 'wt-1',
      owner: localMoveOwner('wt-1')
    })

    expect(result.ok).toBe(true)
    const moved = useAppStore.getState().openFiles[0]!
    expect(moved.filePath).toBe('\\\\wsl$\\Ubuntu\\repo\\dst\\a.ts')
    expect(useAppStore.getState().editorDrafts[moved.id]).toBe('wsl draft')
  })

  it('preserves a legal backslash in a POSIX/SSH filename (no separator invention)', async () => {
    // POSIX backslashes are filename data, never separators in either source or destination.
    const state = useAppStore.getState()
    state.openFile(
      {
        filePath: '/repo/src/a\\b.txt',
        relativePath: 'src/a\\b.txt',
        worktreeId: 'wt-1',
        language: 'plaintext',
        mode: 'edit'
      },
      { suppressActiveRuntimeFallback: true }
    )

    await remap({
      fromPath: '/repo/src',
      toPath: '/repo/dst',
      worktreePath: '/repo',
      worktreeId: 'wt-1',
      owner: localMoveOwner('wt-1')
    })

    expect(useAppStore.getState().openFiles[0]!.filePath).toBe('/repo/dst/a\\b.txt')
  })

  it('closes a renamed file’s old host tab past its pin without force, but never one the server renamed in place', async () => {
    // Data loss: `force` would drop text typed on the host; closing a tab renamed in place loses the user's pinned tab.
    const status = createCompatibleRuntimeStatusResponse()
    const closes: unknown[] = []
    vi.stubGlobal('api', {
      ...window.api,
      runtimeEnvironments: {
        call: async ({ method, params }: { method: string; params?: unknown }) => {
          if (method === 'session.tabs.close') {
            closes.push(params)
          }
          if (method === 'layout.apply') {
            const reply = await layoutApplyTestTransport.call(params)
            // No server stream is open, so a frame position would be waited for in vain.
            return { ok: true, result: { ...reply, frameSeq: undefined }, _meta: status._meta }
          }
          return method === 'status.get'
            ? status
            : { ok: true, result: { ok: true, closed: true }, _meta: status._meta }
        }
      }
    })
    useAppStore.setState({
      worktreesByRepo: {
        repo: [
          makeWorktree({ id: 'wt-1', repoId: 'repo', path: '/repo', hostId: 'runtime:env-remote' })
        ]
      }
    })
    for (const name of ['in-place.md', 'a.md']) {
      useAppStore.getState().openFile({
        filePath: `/repo/${name}`,
        relativePath: name,
        worktreeId: 'wt-1',
        runtimeEnvironmentId: 'env-remote',
        language: 'markdown',
        mode: 'edit'
      })
    }
    await main.settle()
    const [inPlace, legacy] = useAppStore.getState().unifiedTabsByWorktree['wt-1']!
    useAppStore.getState().pinTab(inPlace!.id)
    useAppStore.getState().pinTab(legacy!.id)
    await main.settle()
    useAppStore.setState((state) => ({
      openFiles: state.openFiles.map((file) => ({ ...file, mirroredFromRuntimeSession: true }))
    }))
    // The server names the same tabs' files by its own ids, which carry no environment.
    const model = loadMainLayoutModel('local', buildWorkspaceSessionPayload(useAppStore.getState()))
    const workspace = model.workspaces['wt-1']!
    const tabs = workspace.tabs.map((tab) => ({
      ...tab,
      entityId: tab.entityId.replace(':env-remote:', ':local:')
    }))
    // From here the transport stands in for the server, whose frames the local stream never draws.
    main.close()
    layoutApplyTestTransport.answerWith('apply')
    layoutApplyTestTransport.useMainModel({
      ...model,
      workspaces: { 'wt-1': { ...workspace, tabs } }
    })
    const renameTo = async (oldPath: string, newName: string): Promise<void> => {
      const rename = renameFileOnDisk({
        oldPath,
        newName,
        worktreeId: 'wt-1',
        worktreePath: '/repo'
      })
      await main.settle()
      await rename
    }
    const stopRoutes = provideServerLayoutApplyRoutes('env-remote', () => ({
      environmentId: 'env-remote',
      serverTabId: (id) => id,
      desktopTabId: (id) => id,
      redraw: () => {}
    }))
    try {
      await renameTo('/repo/in-place.md', 'renamed.md')
      expect(layoutApplyTestTransport.mainModel?.workspaces['wt-1']?.tabs).toContainEqual(
        expect.objectContaining({
          id: inPlace!.id,
          entityId: 'editor:wt-1:local:%2Frepo%2Frenamed.md',
          isPinned: true
        })
      )
      stopRoutes()
      // Closes leave in order, so one for the first rename would arrive before this one.
      await renameTo('/repo/a.md', 'b.md')
      expect(useAppStore.getState().openFiles.map((file) => file.filePath)).toEqual([
        '/repo/renamed.md',
        '/repo/b.md'
      ])
      await vi.waitFor(() => expect(closes).toHaveLength(1), 10_000)
      expect(closes[0]).toMatchObject({ tabId: legacy!.id, reason: 'user', pinConfirmed: true })
      expect(closes[0]).not.toHaveProperty('force')
    } finally {
      stopRoutes()
      vi.unstubAllGlobals()
      clearRuntimeCompatibilityCache()
    }
  })

  it('a Save between a rename’s disk move and its tab rekey writes no file under the old name and keeps a frame view’s input', async () => {
    // Data loss: the saved text landed in a new file under the old name; the renamed tab, marked clean, reloaded the older text.
    // A frame view (a PDF form, a plugin editor) can hold input that nothing has handed over yet; flush it into the draft, which the rename moves with the tab. Nothing is written.
    const OLD = 'old text\n'
    const SAVED = 'old text\nthe paragraph the user saved\n'
    const disk = createFakeEditorDisk({ '/repo/a.md': OLD })
    vi.stubGlobal('api', {
      fs: {
        ...disk.fs,
        readFile: async ({ filePath }: { filePath: string }) => {
          const content = disk.files.get(filePath)
          if (content === undefined) {
            throw new Error(`ENOENT: no such file ${filePath}`)
          }
          return { content, isBinary: false }
        },
        rename: async ({ oldPath, newPath }: { oldPath: string; newPath: string }) => {
          disk.files.set(newPath, disk.files.get(oldPath)!)
          disk.files.delete(oldPath)
          return { ok: true }
        }
      }
    })
    useAppStore.setState({
      repos: [{ id: 'repo', path: '/repo', displayName: 'repo', badgeColor: '', addedAt: 0 }],
      worktreesByRepo: {
        repo: [makeWorktree({ id: 'wt-1', repoId: 'repo', path: '/repo', hostId: 'local' })]
      }
    })
    const detach = attachEditorAutosaveController(useAppStore)
    let unregisterFrame = (): void => {}
    try {
      const state = useAppStore.getState()
      state.openFile({
        filePath: '/repo/a.md',
        relativePath: 'a.md',
        worktreeId: 'wt-1',
        language: 'markdown',
        mode: 'edit'
      })
      await main.settle()
      const tab = () => useAppStore.getState().openFiles[0]!
      state.setLastKnownDiskSignature(tab().id, getDiskBaselineSignature(OLD))
      state.setEditorDraft(tab().id, SAVED)
      state.markFileDirty(tab().id, true)

      // Main holds its answer: the file is already moved on disk, but the tab still has the old path.
      layoutApplyTestTransport.answerWith('pending')
      const rename = renameFileOnDisk({
        oldPath: '/repo/a.md',
        newName: 'b.md',
        worktreeId: 'wt-1',
        worktreePath: '/repo'
      })
      await vi.waitFor(() => expect(layoutApplyTestTransport.pendingCount).toBe(1))
      expect([disk.files.has('/repo/a.md'), tab().filePath]).toEqual([false, '/repo/a.md'])

      const TYPED_IN_FRAME = 'old text\nthe paragraph the user saved\ntyped in the frame\n'
      unregisterFrame = registerEditorFrameFlush(tab().id, async () => {
        useAppStore.getState().setEditorDraft(tab().id, TYPED_IN_FRAME)
        return true
      })
      const refused = attemptEditorFileSave({ fileId: tab().id, fallbackContent: SAVED })
      // A save that enters the queue, as on main, writes before main answers the rename.
      await refused
      layoutApplyTestTransport.answerWith('apply')
      layoutApplyTestTransport.answerPending()
      await rename
      await main.settle()

      const outcome = async (saved: Promise<boolean>): Promise<unknown> => ({
        saved: await saved,
        files: [...disk.files],
        tab: { path: tab().filePath, dirty: tab().isDirty },
        draft: useAppStore.getState().editorDrafts[tab().id]
      })
      // The Save in the gap is refused, the frame's input is in the draft, and both stay in the renamed tab.
      expect(await outcome(refused)).toEqual({
        saved: false,
        files: [['/repo/b.md', OLD]],
        tab: { path: '/repo/b.md', dirty: true },
        draft: TYPED_IN_FRAME
      })
      // The next Save lands in the renamed file.
      expect(
        await outcome(attemptEditorFileSave({ fileId: tab().id, fallbackContent: SAVED }))
      ).toEqual({
        saved: true,
        files: [['/repo/b.md', TYPED_IN_FRAME]],
        tab: { path: '/repo/b.md', dirty: false },
        draft: undefined
      })
    } finally {
      unregisterFrame()
      detach()
      vi.unstubAllGlobals()
    }
  })
})
