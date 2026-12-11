import { editorModelRegistry } from '@/lib/editor/monaco/editor-model-registry'
import { useAppStore } from '@/store/index'
import { isKeptEditorBufferView } from '@/store/slices/editor/buffers/editor-buffer-kept'
import { getDiffViewerMonacoModelPathPrefixes } from '../../diff/monaco-view/diff-monaco-model-disposal'
import {
  hasEditorFrameFlush,
  hasPendingEditorBufferChange
} from '../../save/flush/editor-pending-flush'
import { createEditorModelOwnerKeyCache } from '../identity/editor-model-owner-key-cache'
import { toEditorModelUri } from '../identity/editor-model-uri'

const DEFAULT_MAX_RETAINED_UNATTACHED_MODELS = 24

/**
 * Disposes excess unattached, clean Monaco models beyond a warm LRU budget.
 * Attached models, dirty/pending/kept buffers, and active view states are never touched.
 */
export function evictExcessUnattachedMonacoModels(
  maxRetained: number = DEFAULT_MAX_RETAINED_UNATTACHED_MODELS
): number {
  const registry = editorModelRegistry.get()
  if (!registry) {
    return 0
  }
  const models = registry.editor.getModels()
  const unattached = models.filter((model) => !model.isDisposed() && !model.isAttachedToEditor())
  if (unattached.length <= maxRetained) {
    return 0
  }

  const state = useAppStore.getState()
  const { ownerKeyOf } = createEditorModelOwnerKeyCache(state)
  const protectedUris = new Set<string>()
  const protectedPathPrefixes: string[] = []

  for (const file of state.openFiles) {
    const isProtected =
      file.isDirty ||
      hasEditorFrameFlush(state, file.id) ||
      hasPendingEditorBufferChange(state, file.id) ||
      isKeptEditorBufferView(state.editorBufferKept, file.id)
    if (!isProtected) {
      continue
    }
    if (file.mode === 'edit') {
      protectedUris.add(
        registry.Uri.parse(toEditorModelUri(file.filePath, ownerKeyOf(file, state))).toString()
      )
    } else if (file.mode === 'diff') {
      const { originalModelPathPrefix, modifiedModelPathPrefix } =
        getDiffViewerMonacoModelPathPrefixes(file.id)
      protectedPathPrefixes.push(originalModelPathPrefix, modifiedModelPathPrefix)
    }
  }

  // `getModels()` returns models in creation order; dispose oldest unattached clean models first.
  const evictable = unattached.filter((model) => {
    const uriString = model.uri.toString()
    if (protectedUris.has(uriString)) {
      return false
    }
    const modelPath = model.uri.path
    return !protectedPathPrefixes.some((prefix) => modelPath.startsWith(prefix))
  })

  const excessCount = evictable.length - maxRetained
  if (excessCount <= 0) {
    return 0
  }

  let disposed = 0
  for (let i = 0; i < excessCount; i++) {
    const model = evictable[i]
    if (!model.isDisposed() && !model.isAttachedToEditor()) {
      model.dispose()
      disposed++
    }
  }
  return disposed
}
