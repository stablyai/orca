// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { liveEditorBufferRecord } from '@/store/slices/editor/buffers/editor-buffer-record'
import * as reconcileMod from '@/store/slices/editor/buffers/editor-buffer-reconcile'
import {
  ORCA_EDITOR_EXTERNAL_TEXT_RELOAD_EVENT,
  ORCA_EDITOR_FILE_SAVED_EVENT,
  notifyEditorExternalFileChange,
  type EditorExternalTextReloadDetail,
  type EditorFileSavedDetail
} from '../autosave/editor-autosave'
import { attachEditorAutosaveController } from '../autosave/editor-autosave-controller'
import { useEditorPanelContentState } from '../loading/useEditorPanelContentState'
import { syncEditorPanelContentCache } from '../loading/editor-panel-content-cache'

const deferred = <T>() => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

const root = '/repo'
const wt1 = 'R::repo-1'
const wt2 = 'R::repo-2'
const filePath = `${root}/notes.md`
const id1 = `${wt1}::${filePath}`
const id2 = `${wt2}::${filePath}`
const makeFile = (o: Partial<OpenFile> = {}): OpenFile => ({
  id: id1,
  filePath,
  relativePath: 'notes.md',
  worktreeId: wt1,
  mode: 'edit',
  language: 'markdown',
  isDirty: false,
  ...o
})
const emitChange = (worktreeId = wt1): void =>
  notifyEditorExternalFileChange({ worktreeId, worktreePath: root, relativePath: 'notes.md' })
const orderOf = (id: string) => liveEditorBufferRecord(useAppStore.getState(), id)!.record.diskOrder

describe('shared recordId watch text-reload admission', () => {
  let initialState: ReturnType<typeof useAppStore.getState>
  let detach: () => void

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    initialState = useAppStore.getState()
    const repo = {
      id: 'R',
      path: root,
      displayName: 'repo',
      badgeColor: '#000',
      addedAt: 0,
      executionHostId: 'local' as const,
      connectionId: null
    }
    const wts = [wt1, wt2].map((id) =>
      makeWorktree({ id, repoId: 'R', path: root, hostId: 'local' })
    )
    useAppStore.setState({
      activeWorktreeId: wt1,
      activeWorkspaceExecutionHostId: 'local',
      repos: [repo],
      worktreesByRepo: { R: wts },
      openFiles: [makeFile(), makeFile({ id: id2, worktreeId: wt2 })],
      editorDrafts: {}
    })
    detach = attachEditorAutosaveController(useAppStore)
  })

  afterEach(() => {
    detach()
    syncEditorPanelContentCache({}, {}, [])
    vi.restoreAllMocks()
    useAppStore.setState(initialState, true)
  })

  it('coalesces shared-root bursts per lifetime, flags dirty-while-queued conflicts, and isolates reopened lifetimes from hung reads', async () => {
    const dispatches: EditorExternalTextReloadDetail[] = []
    const load1 = deferred<void>()
    const loadDirty = deferred<void>()
    const hungLoad = deferred<void>()
    const holds = new Map<number, Promise<void>>([
      [1, load1.promise],
      [3, loadDirty.promise],
      [4, hungLoad.promise]
    ])
    const onReload = (e: Event): void => {
      const detail = (e as CustomEvent<EditorExternalTextReloadDetail>).detail
      dispatches.push(detail)
      const hold = holds.get(dispatches.length)
      if (hold) {
        detail.collectLoad(hold)
      }
    }
    window.addEventListener(ORCA_EDITOR_EXTERNAL_TEXT_RELOAD_EVENT, onReload)
    const reconcileSpy = vi.spyOn(reconcileMod, 'reconcileEditorBufferRecords')
    try {
      const before = liveEditorBufferRecord(useAppStore.getState(), id1)!
      emitChange(wt1)
      emitChange(wt2)
      emitChange(wt1)
      expect(dispatches).toHaveLength(1)
      expect(dispatches[0].recordId).toBe(before.recordId)
      expect(new Set(dispatches[0].viewIds)).toEqual(new Set([id1, id2]))
      expect(orderOf(id1)).toBe(dispatches[0].diskOrder)
      expect(reconcileSpy).not.toHaveBeenCalled()

      load1.resolve()
      await vi.waitFor(() => expect(dispatches).toHaveLength(2))
      expect(dispatches[1].diskOrder).toBeGreaterThan(dispatches[0].diskOrder)
      expect(reconcileSpy).not.toHaveBeenCalled()

      // Clean tab turns dirty while a second watch event is queued: raises conflict without reloading.
      emitChange(wt1)
      emitChange(wt1)
      expect(dispatches).toHaveLength(3)
      useAppStore.getState().markFileDirty(id1, true)
      useAppStore.getState().setEditorDraft(id1, 'unsaved')
      const dirtyOrder = orderOf(id1)
      loadDirty.resolve()
      await vi.waitFor(() =>
        expect(useAppStore.getState().openFiles.find((f) => f.id === id1)?.externalMutation).toBe(
          'changed'
        )
      )
      expect([dispatches.length, orderOf(id1)]).toEqual([3, dirtyOrder])

      // Hung read on lifetime 1: close + reopen starts lifetime 2 immediately and retired job never touches it.
      useAppStore.setState({ openFiles: [], editorDrafts: {} })
      useAppStore.setState({ openFiles: [makeFile()], editorDrafts: {} })
      emitChange(wt1)
      emitChange(wt1)
      expect(dispatches).toHaveLength(4)
      useAppStore.setState({ openFiles: [] })
      useAppStore.setState({ openFiles: [makeFile()] })
      emitChange(wt1)
      expect(dispatches).toHaveLength(5)
      const replacementOrder = orderOf(id1)
      hungLoad.resolve()
      await Promise.resolve()
      await Promise.resolve()
      expect([dispatches.length, orderOf(id1)]).toEqual([5, replacementOrder])
    } finally {
      window.removeEventListener(ORCA_EDITOR_EXTERNAL_TEXT_RELOAD_EVENT, onReload)
    }
  })

  it('causes zero extra React re-renders on repeat stale watch ticks for a hidden cached tab while still rejecting older writes', async () => {
    const file = makeFile()
    useAppStore.setState({ openFiles: [file], editorDrafts: {} })
    syncEditorPanelContentCache({ [id1]: { content: 'v1', isBinary: false } }, {}, [file])
    let renders = 0
    let latest: string | undefined
    const rootUi = createRoot(document.createElement('div'))
    const Harness = (): null => {
      renders += 1
      latest = useEditorPanelContentState({
        activeFile: null,
        isVisible: false,
        isChangesMode: false,
        openFiles: [file],
        gitStatusEntries: undefined,
        editorViewMode: {}
      }).fileContents[id1]?.content
      return null
    }
    try {
      await act(async () => rootUi.render(createElement(Harness)))
      const mountedRenders = renders
      await act(async () => {
        for (let i = 0; i < 10; i += 1) {
          emitChange(wt1)
        }
      })
      expect(renders).toBe(mountedRenders)
      await act(async () => {
        window.dispatchEvent(
          new CustomEvent<EditorFileSavedDetail>(ORCA_EDITOR_FILE_SAVED_EVENT, {
            detail: {
              fileId: id1,
              content: 'stale-old',
              recordViewIds: [id1],
              diskOrder: orderOf(id1) - 1
            }
          })
        )
      })
      expect([latest, renders]).toEqual(['v1', mountedRenders])
    } finally {
      await act(async () => rootUi.unmount())
    }
  })
})
