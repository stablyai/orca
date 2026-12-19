// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import {
  drawTabsFromMain,
  type TabsDrawnFromMain
} from '@/store/slices/tabs/tabs-drawn-from-main.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { getDiskBaselineSignature } from '../../../../../shared/file-write/disk-baseline-signature'
import { notifyEditorExternalFileChange } from '../autosave/editor-autosave'
import { useEditorPanelContentState } from '../loading/useEditorPanelContentState'
import { useEditorContentChangeHandler } from '../model-lifetime/buffer-text/use-editor-content-change-handler'
import { registerPendingEditorFlush } from '../save/flush/editor-pending-flush'
import { markFileChangedOnDisk } from './editor-changed-on-disk-mark'
import { keepTabEditsOverExternalChange } from './ExternalFileChangeBanner'

const disk = vi.hoisted(() => new Map<string, string>())
const readFile = vi.hoisted(() =>
  vi.fn(async ({ filePath }: { filePath: string }) => ({
    content: disk.get(filePath) ?? '',
    isBinary: false
  }))
)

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
vi.mock('@/lib/workspace/ownership/connection-context', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getConnectionIdForFile: () => undefined,
  isWorktreeConnectionResolved: () => true
}))
vi.mock('@/lib/files/access/file-owner-runtime-target', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getRuntimeTargetForFileOwner: () => ({ kind: 'local' }),
  requireRuntimeTargetForFileOwner: () => ({ kind: 'local' })
}))
vi.mock('@/runtime/files/reads/runtime-file-read-client', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readRuntimeFileContent: readFile
}))
vi.mock('@/runtime/source-control/git/runtime-git-diff-client', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getRuntimeGitDiff: async () => ({
    kind: 'text',
    originalContent: OPENED,
    modifiedContent: disk.get(PATH) ?? '',
    originalIsBinary: false,
    modifiedIsBinary: false
  })
}))

const PATH = '/repo/a.txt'
const OPENED = 'one\ntwo\n'
const EXTERNAL = 'one\ntwo\nfrom another editor\n'
const MINE = 'one\ntwo edited\n'

const openTab = async (worktreeId: string): Promise<string> => {
  const id = await useAppStore.getState().openFile({
    filePath: PATH,
    relativePath: 'a.txt',
    worktreeId,
    language: 'plaintext',
    mode: 'edit'
  })
  return id ?? ''
}

const stored = (id: string): OpenFile => {
  const found = useAppStore.getState().openFiles.find((file) => file.id === id)
  if (!found) {
    throw new Error(`no tab ${id}`)
  }
  return found
}

/** EditorPanel's loaded-text cache and Monaco change handler, which decide dirtiness. */
function mountPanel(activeId: string) {
  return renderHook(
    ({ activeFileId }) => {
      const openFiles = useAppStore((s) => s.openFiles)
      const { fileContents, diffContents } = useEditorPanelContentState({
        activeFile: openFiles.find((file) => file.id === activeFileId) ?? null,
        isChangesMode: false,
        openFiles,
        gitStatusEntries: undefined,
        editorViewMode: {}
      })
      return {
        fileContents,
        onChange: useEditorContentChangeHandler({ fileContents, diffContents })
      }
    },
    { initialProps: { activeFileId: activeId } }
  )
}

describe('Keep My Edits on a dirty model', () => {
  let panel: ReturnType<typeof mountPanel>
  let a: string
  let main: TabsDrawnFromMain

  const type = (id: string, text: string): void => {
    act(() => panel.result.current.onChange(stored(id), text))
  }
  const changeOnDisk = (id: string): void => {
    act(() => {
      disk.set(PATH, EXTERNAL)
      markFileChangedOnDisk(useAppStore.getState(), stored(id), {
        connectionId: undefined,
        origin: 'live'
      })
    })
    expect(stored(id).externalMutation).toBe('changed')
    readFile.mockClear()
  }
  const keepEdits = async (id: string): Promise<void> => {
    keepTabEditsOverExternalChange(stored(id))
    await waitFor(() =>
      expect(stored(id).lastKnownDiskSignature).toBe(getDiskBaselineSignature(EXTERNAL))
    )
  }
  const changeOnDiskAndKeep = async (id: string): Promise<void> => {
    changeOnDisk(id)
    await keepEdits(id)
  }
  /** A watcher event: the panel showing the clean tab rereads it, others keep their text. */
  const reloadFromWatcher = (): void =>
    notifyEditorExternalFileChange({
      worktreeId: 'wt-1',
      worktreePath: '/repo',
      relativePath: 'a.txt'
    })
  const holdNextRead = (): (() => void) => {
    let release = (): void => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    readFile.mockImplementationOnce(async ({ filePath }) => {
      await gate
      return { content: disk.get(filePath) ?? '', isBinary: false }
    })
    return release
  }

  beforeEach(async () => {
    useAppStore.setState(useAppStore.getInitialState(), true)
    disk.clear()
    disk.set(PATH, OPENED)
    useAppStore.setState({
      worktreesByRepo: {
        'repo-1': [
          makeWorktree({ id: 'wt-1', repoId: 'repo-1', path: '/repo', hostId: 'local' }),
          makeWorktree({ id: 'wt-2', repoId: 'repo-1', path: '/repo', hostId: 'local' })
        ]
      }
    })
    main = await drawTabsFromMain(useAppStore)
    a = await openTab('wt-1')
    panel = mountPanel(a)
    await waitFor(() => expect(stored(a).lastKnownDiskSignature).toBeDefined())
  })
  afterEach(() => {
    cleanup()
    main.close()
  })

  it('stays dirty after undoing back to the opened text, and goes clean at the disk text', async () => {
    type(a, MINE)
    await changeOnDiskAndKeep(a)

    // Keep's own read is the only one: the drafted tab is not reread over its draft.
    expect(readFile).toHaveBeenCalledTimes(1)
    type(a, OPENED)
    expect(stored(a).isDirty).toBe(true)
    expect(useAppStore.getState().editorDrafts[a]).toBe(OPENED)

    type(a, EXTERNAL)
    expect(stored(a).isDirty).toBe(false)
  })

  it('moves the loaded text of every view of the shared model', async () => {
    const b = await openTab('wt-2')
    panel.rerender({ activeFileId: b })
    await waitFor(() => expect(panel.result.current.fileContents[b]?.content).toBe(OPENED))
    panel.rerender({ activeFileId: a })
    type(a, MINE)
    await changeOnDiskAndKeep(a)

    type(b, OPENED)
    expect(stored(b).isDirty).toBe(true)
  })

  it('moves the modified side an unstaged diff tab compares against', async () => {
    useAppStore.getState().openDiff('wt-1', PATH, 'a.txt', 'plaintext', false)
    const diff = useAppStore.getState().openFiles.find((file) => file.mode === 'diff')?.id ?? ''
    panel.rerender({ activeFileId: diff })
    await waitFor(() => expect(stored(diff).lastKnownDiskSignature).toBeDefined())
    type(diff, MINE)
    await changeOnDiskAndKeep(diff)

    expect(readFile).toHaveBeenCalledTimes(1)
    type(diff, OPENED)
    expect(stored(diff).isDirty).toBe(true)
    type(diff, EXTERNAL)
    expect(stored(diff).isDirty).toBe(false)
  })

  it('stays dirty when undo reaches the opened text before the Keep read finishes', async () => {
    type(a, MINE)
    changeOnDisk(a)
    const release = holdNextRead()
    keepTabEditsOverExternalChange(stored(a))
    type(a, OPENED)

    release()
    await waitFor(() =>
      expect(stored(a).lastKnownDiskSignature).toBe(getDiskBaselineSignature(EXTERNAL))
    )
    await waitFor(() => expect(stored(a).isDirty).toBe(true))
    expect(useAppStore.getState().editorDrafts[a]).toBe(OPENED)
    expect(panel.result.current.fileContents[a]?.content).toBe(EXTERNAL)

    type(a, EXTERNAL)
    expect(stored(a).isDirty).toBe(false)
  })

  it('keeps the undone text when another panel still caches older text', async () => {
    const NEWER = 'one\ntwo\nsaved earlier\n'
    const other = panel
    other.rerender({ activeFileId: 'another tab' })
    panel = mountPanel(a)
    disk.set(PATH, NEWER)
    act(() => reloadFromWatcher())
    await waitFor(() => expect(panel.result.current.fileContents[a]?.content).toBe(NEWER))
    expect(other.result.current.fileContents[a]?.content).toBe(OPENED)

    type(a, MINE)
    changeOnDisk(a)
    const release = holdNextRead()
    keepTabEditsOverExternalChange(stored(a))
    type(a, NEWER)

    release()
    await waitFor(() =>
      expect(stored(a).lastKnownDiskSignature).toBe(getDiskBaselineSignature(EXTERNAL))
    )
    expect(stored(a).isDirty).toBe(true)
    expect(useAppStore.getState().editorDrafts[a]).toBe(NEWER)
  })

  it('ignores a reload that started before the edits and finishes after Keep', async () => {
    readFile.mockClear()
    const release = holdNextRead()
    act(() => reloadFromWatcher())
    await waitFor(() => expect(readFile).toHaveBeenCalledTimes(1))
    type(a, MINE)
    await changeOnDiskAndKeep(a)
    disk.set(PATH, OPENED)
    await act(async () => release())

    type(a, OPENED)
    expect(stored(a).isDirty).toBe(true)
  })

  it('stays clean when undo reaches the opened text and the disk text is that text', async () => {
    type(a, MINE)
    changeOnDisk(a)
    disk.set(PATH, OPENED)
    const release = holdNextRead()
    keepTabEditsOverExternalChange(stored(a))
    type(a, OPENED)

    release()
    await waitFor(() =>
      expect(stored(a).lastKnownDiskSignature).toBe(getDiskBaselineSignature(OPENED))
    )
    expect(stored(a).isDirty).toBe(false)
    expect(useAppStore.getState().editorDrafts[a]).toBeUndefined()
  })

  it('moves the modified side of a diff tab undone before the Keep read finishes', async () => {
    useAppStore.getState().openDiff('wt-1', PATH, 'a.txt', 'plaintext', false)
    const diff = useAppStore.getState().openFiles.find((file) => file.mode === 'diff')?.id ?? ''
    panel.rerender({ activeFileId: diff })
    await waitFor(() => expect(stored(diff).lastKnownDiskSignature).toBeDefined())
    type(diff, MINE)
    changeOnDisk(diff)
    const release = holdNextRead()
    keepTabEditsOverExternalChange(stored(diff))
    type(diff, OPENED)

    release()
    await waitFor(() =>
      expect(stored(diff).lastKnownDiskSignature).toBe(getDiskBaselineSignature(EXTERNAL))
    )
    expect(stored(diff).isDirty).toBe(true)
    type(diff, EXTERNAL)
    expect(stored(diff).isDirty).toBe(false)
  })

  it('goes clean when the text typed during the Keep read is the disk text', async () => {
    type(a, MINE)
    changeOnDisk(a)
    const release = holdNextRead()
    keepTabEditsOverExternalChange(stored(a))
    type(a, EXTERNAL)
    expect(stored(a).isDirty).toBe(true)

    release()
    await waitFor(() =>
      expect(stored(a).lastKnownDiskSignature).toBe(getDiskBaselineSignature(EXTERNAL))
    )
    await waitFor(() => expect(panel.result.current.fileContents[a]?.content).toBe(EXTERNAL))
    expect(stored(a).isDirty).toBe(false)
    expect(useAppStore.getState().editorDrafts[a]).toBeUndefined()

    type(a, MINE)
    expect(stored(a).isDirty).toBe(true)
  })

  it('stays dirty when the text typed during the Keep read differs from the disk text', async () => {
    const DIFFERENT = 'one\ntwo edited again\n'
    type(a, MINE)
    changeOnDisk(a)
    const release = holdNextRead()
    keepTabEditsOverExternalChange(stored(a))
    type(a, DIFFERENT)

    release()
    await waitFor(() =>
      expect(stored(a).lastKnownDiskSignature).toBe(getDiskBaselineSignature(EXTERNAL))
    )
    await waitFor(() => expect(panel.result.current.fileContents[a]?.content).toBe(EXTERNAL))
    expect(stored(a).isDirty).toBe(true)
    expect(useAppStore.getState().editorDrafts[a]).toBe(DIFFERENT)
  })

  it('commits typing a rich editor has not serialized before it moves the loaded text', async () => {
    type(a, MINE)
    changeOnDisk(a)
    type(a, OPENED)
    const release = holdNextRead()
    keepTabEditsOverExternalChange(stored(a))

    const TYPED = 'one\ntwo\ntyped while Keep read\n'
    let pending: string | null = TYPED
    const unregister = registerPendingEditorFlush(a, () => {
      if (pending !== null) {
        const text = pending
        pending = null
        panel.result.current.onChange(stored(a), text)
      }
    })
    useAppStore.getState().markFileDirty(a, true)
    release()
    await waitFor(() =>
      expect(stored(a).lastKnownDiskSignature).toBe(getDiskBaselineSignature(EXTERNAL))
    )
    unregister()

    expect(pending).toBeNull()
    expect(stored(a).isDirty).toBe(true)
    expect(useAppStore.getState().editorDrafts[a]).toBe(TYPED)
    expect(panel.result.current.fileContents[a]?.content).toBe(EXTERNAL)
  })

  it('still moves the baseline when a pane refuses to commit its pending input', async () => {
    type(a, MINE)
    changeOnDisk(a)
    const unregister = registerPendingEditorFlush(a, () => {
      throw new Error('Resolve the pending CSV cell edit before saving.')
    })
    await keepEdits(a)
    unregister()

    expect(stored(a).externalMutation).toBeUndefined()
    expect(stored(a).isDirty).toBe(true)
    expect(useAppStore.getState().editorDrafts[a]).toBe(MINE)
    expect(panel.result.current.fileContents[a]?.content).toBe(EXTERNAL)
  })
})
