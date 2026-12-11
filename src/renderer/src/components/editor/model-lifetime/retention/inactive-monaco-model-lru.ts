import type { StoreApi } from 'zustand'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { editorModelRegistry } from '@/lib/editor/monaco/editor-model-registry'
import { toEditorModelUri } from '../identity/editor-model-uri'
import { createEditorModelOwnerKeyCache } from '../identity/editor-model-owner-key-cache'
import { getDiffViewerMonacoModelPathPrefixes } from '../../diff/monaco-view/diff-monaco-model-disposal'
import {
  isKeptEditorBufferView,
  type EditorBufferKeptRecords
} from '@/store/slices/editor/buffers/editor-buffer-kept'
import type { EditorBufferViewIndex } from '@/store/slices/editor/buffers/editor-buffer-views'
import type { EditorBufferRouteState } from '@/store/slices/editor/buffers/editor-buffer-identity-cache'

// Bound idle Monaco ITextModel memory across 30-50 worktrees while keeping recent tabs instant.
export const MAX_RETAINED_MONACO_MODELS = 32

type InactiveModelLruStore = Pick<
  StoreApi<
    EditorBufferRouteState &
      Partial<EditorBufferViewIndex> & {
        openFiles: OpenFile[]
        activeFileId: string | null
        activeWorktreeId: string | null
        editorBufferKept?: EditorBufferKeptRecords
      }
  >,
  'getState' | 'subscribe'
>

/** Evicts oldest unattached, clean, inactive-worktree Monaco models when live count exceeds cap. */
export function attachInactiveMonacoModelLru(
  store: InactiveModelLruStore,
  bridge = editorModelRegistry,
  maxModels = MAX_RETAINED_MONACO_MODELS
): () => void {
  let prevActiveFileId = store.getState().activeFileId
  let prevActiveWorktreeId = store.getState().activeWorktreeId
  let prevOpenFilesLen = store.getState().openFiles.length
  const lastTouchedByUri = new Map<string, number>()
  let touchSeq = 0
  let scheduled = false
  let active = true
  const { ownerKeyOf } = createEditorModelOwnerKeyCache(store.getState())

  const touchActiveFile = (state: ReturnType<InactiveModelLruStore['getState']>): void => {
    if (!state.activeFileId) {
      return
    }
    const file = state.openFiles.find((f) => f.id === state.activeFileId)
    if (!file) {
      return
    }
    if (file.mode === 'edit') {
      const uri = toEditorModelUri(file.filePath, ownerKeyOf(file, state))
      lastTouchedByUri.set(uri, ++touchSeq)
    } else if (file.mode === 'diff') {
      const { originalModelPathPrefix, modifiedModelPathPrefix } =
        getDiffViewerMonacoModelPathPrefixes(file.id)
      lastTouchedByUri.set(originalModelPathPrefix, ++touchSeq)
      lastTouchedByUri.set(modifiedModelPathPrefix, ++touchSeq)
    }
  }

  const sweep = (): void => {
    const registry = bridge.get()
    if (!registry) {
      return
    }
    const models = registry.editor.getModels()
    if (models.length <= maxModels) {
      return
    }
    const state = store.getState()
    const protectedUris = new Set<string>()
    const protectedPrefixes: string[] = []
    for (const file of state.openFiles) {
      const isProtected =
        file.isDirty ||
        file.id === state.activeFileId ||
        (state.activeWorktreeId !== null && file.worktreeId === state.activeWorktreeId) ||
        (state.editorBufferKept !== undefined &&
          isKeptEditorBufferView(state.editorBufferKept, file.id))
      if (!isProtected) {
        continue
      }
      if (file.mode === 'edit') {
        protectedUris.add(toEditorModelUri(file.filePath, ownerKeyOf(file, state)))
      }
      const { originalModelPathPrefix, modifiedModelPathPrefix } =
        getDiffViewerMonacoModelPathPrefixes(file.id)
      protectedPrefixes.push(originalModelPathPrefix, modifiedModelPathPrefix)
    }

    const evictable: { model: (typeof models)[number]; touched: number }[] = []
    for (const model of models) {
      if (model.isAttachedToEditor()) {
        continue
      }
      const uriStr = model.uri.toString()
      if (protectedUris.has(uriStr)) {
        continue
      }
      const pathStr = model.uri.path
      if (protectedPrefixes.some((prefix) => pathStr.startsWith(prefix))) {
        continue
      }
      evictable.push({ model, touched: lastTouchedByUri.get(uriStr) ?? 0 })
    }
    if (evictable.length === 0) {
      return
    }
    evictable.sort((a, b) => a.touched - b.touched)
    let toEvict = models.length - maxModels
    for (const { model } of evictable) {
      if (toEvict <= 0) {
        break
      }
      if (!model.isAttachedToEditor()) {
        lastTouchedByUri.delete(model.uri.toString())
        model.dispose()
        toEvict -= 1
      }
    }
  }

  const scheduleSweep = (): void => {
    if (!active || scheduled) {
      return
    }
    scheduled = true
    queueMicrotask(() => {
      scheduled = false
      if (active) {
        sweep()
      }
    })
  }

  touchActiveFile(store.getState())
  const unsubscribe = store.subscribe(() => {
    const state = store.getState()
    const changed =
      state.activeFileId !== prevActiveFileId ||
      state.activeWorktreeId !== prevActiveWorktreeId ||
      state.openFiles.length !== prevOpenFilesLen
    if (!changed) {
      return
    }
    prevActiveFileId = state.activeFileId
    prevActiveWorktreeId = state.activeWorktreeId
    prevOpenFilesLen = state.openFiles.length
    touchActiveFile(state)
    scheduleSweep()
  })

  return () => {
    active = false
    unsubscribe()
    lastTouchedByUri.clear()
  }
}
