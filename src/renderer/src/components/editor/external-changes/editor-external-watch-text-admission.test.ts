// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { liveEditorBufferRecord } from '@/store/slices/editor/buffers/editor-buffer-record'
import {
  ORCA_EDITOR_EXTERNAL_TEXT_RELOAD_EVENT,
  notifyEditorExternalFileChange,
  type EditorExternalTextReloadDetail
} from '../autosave/editor-autosave'
import { attachEditorAutosaveController } from '../autosave/editor-autosave-controller'

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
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

function makeFile(overrides: Partial<OpenFile> = {}): OpenFile {
  return {
    id: id1,
    filePath,
    relativePath: 'notes.md',
    worktreeId: wt1,
    mode: 'edit',
    language: 'markdown',
    isDirty: false,
    ...overrides
  }
}

describe('shared recordId watch text-reload admission', () => {
  let initialState: ReturnType<typeof useAppStore.getState>
  let detach: () => void

  beforeEach(() => {
    initialState = useAppStore.getState()
    useAppStore.setState({
      activeWorktreeId: wt1,
      activeWorkspaceExecutionHostId: 'local',
      repos: [
        {
          id: 'R',
          path: root,
          displayName: 'repo',
          badgeColor: '#000',
          addedAt: 0,
          executionHostId: 'local',
          connectionId: null
        }
      ],
      worktreesByRepo: {
        R: [
          makeWorktree({ id: wt1, repoId: 'R', path: root, hostId: 'local' }),
          makeWorktree({ id: wt2, repoId: 'R', path: root, hostId: 'local' })
        ]
      },
      openFiles: [makeFile(), makeFile({ id: id2, worktreeId: wt2 })],
      editorDrafts: {}
    })
    detach = attachEditorAutosaveController(useAppStore)
  })

  afterEach(() => {
    detach()
    useAppStore.setState(initialState, true)
  })

  it('coalesces shared-root bursts per recordId (1 running + 1 latest) and fans out all current members', async () => {
    const dispatches: EditorExternalTextReloadDetail[] = []
    const firstLoad = deferred<void>()
    const onReload = (event: Event): void => {
      const detail = (event as CustomEvent<EditorExternalTextReloadDetail>).detail
      dispatches.push(detail)
      if (dispatches.length === 1) {
        detail.collectLoad(firstLoad.promise)
      }
    }
    window.addEventListener(ORCA_EDITOR_EXTERNAL_TEXT_RELOAD_EVENT, onReload)
    try {
      const before = liveEditorBufferRecord(useAppStore.getState(), id1)!
      // Burst from both shared-root owners sharing one recordId.
      notifyEditorExternalFileChange({
        worktreeId: wt1,
        worktreePath: root,
        relativePath: 'notes.md'
      })
      notifyEditorExternalFileChange({
        worktreeId: wt2,
        worktreePath: root,
        relativePath: 'notes.md'
      })
      notifyEditorExternalFileChange({
        worktreeId: wt1,
        worktreePath: root,
        relativePath: 'notes.md'
      })

      expect(dispatches).toHaveLength(1)
      expect(dispatches[0].recordId).toBe(before.recordId)
      expect(new Set(dispatches[0].viewIds)).toEqual(new Set([id1, id2]))
      const duringFirst = liveEditorBufferRecord(useAppStore.getState(), id1)!.record
      expect(duringFirst.diskOrder).toBe(dispatches[0].diskOrder)
      expect(duringFirst.committedDiskOrder).toBeUndefined()

      firstLoad.resolve()
      await vi.waitFor(() => expect(dispatches).toHaveLength(2))
      expect(dispatches[1].diskOrder).toBeGreaterThan(dispatches[0].diskOrder)

      // No visible reader (nothing collected) completes immediately so a follow-up dispatches synchronously.
      notifyEditorExternalFileChange({
        worktreeId: wt1,
        worktreePath: root,
        relativePath: 'notes.md'
      })
      expect(dispatches).toHaveLength(3)
    } finally {
      window.removeEventListener(ORCA_EDITOR_EXTERNAL_TEXT_RELOAD_EVENT, onReload)
    }
  })

  it('skips dirty records without advancing diskOrder and retires queued jobs on close/reopen', async () => {
    const dispatches: EditorExternalTextReloadDetail[] = []
    const firstLoad = deferred<void>()
    let holdFirst = false
    const onReload = (event: Event): void => {
      const detail = (event as CustomEvent<EditorExternalTextReloadDetail>).detail
      dispatches.push(detail)
      if (holdFirst && dispatches.length === 1) {
        detail.collectLoad(firstLoad.promise)
      }
    }
    window.addEventListener(ORCA_EDITOR_EXTERNAL_TEXT_RELOAD_EVENT, onReload)
    try {
      // Dirty record keeps its diskOrder untouched while externalMutation still flags.
      useAppStore.getState().markFileDirty(id1, true)
      useAppStore.getState().setEditorDraft(id1, 'unsaved')
      const beforeOrder = liveEditorBufferRecord(useAppStore.getState(), id1)!.record.diskOrder
      notifyEditorExternalFileChange({
        worktreeId: wt1,
        worktreePath: root,
        relativePath: 'notes.md'
      })
      expect(dispatches).toHaveLength(0)
      expect(liveEditorBufferRecord(useAppStore.getState(), id1)!.record.diskOrder).toBe(
        beforeOrder
      )
      expect(useAppStore.getState().openFiles.find((f) => f.id === id1)?.externalMutation).toBe(
        'changed'
      )

      // Close last view and reopen same ID while a follow-up job is queued: replacement is untouched.
      holdFirst = true
      useAppStore.setState({ openFiles: [], editorDrafts: {} })
      useAppStore.setState({ openFiles: [makeFile()], editorDrafts: {} })
      notifyEditorExternalFileChange({
        worktreeId: wt1,
        worktreePath: root,
        relativePath: 'notes.md'
      })
      notifyEditorExternalFileChange({
        worktreeId: wt1,
        worktreePath: root,
        relativePath: 'notes.md'
      })
      expect(dispatches).toHaveLength(1)
      useAppStore.setState({ openFiles: [] })
      useAppStore.setState({ openFiles: [makeFile()] })
      const replacementOrder = liveEditorBufferRecord(useAppStore.getState(), id1)!.record.diskOrder
      firstLoad.resolve()
      await Promise.resolve()
      await Promise.resolve()
      expect(dispatches).toHaveLength(1)
      expect(liveEditorBufferRecord(useAppStore.getState(), id1)!.record.diskOrder).toBe(
        replacementOrder
      )
    } finally {
      window.removeEventListener(ORCA_EDITOR_EXTERNAL_TEXT_RELOAD_EVENT, onReload)
    }
  })
})
