import type * as Monaco from 'monaco-editor'
import { detectLanguage } from '../../../../../shared/editor-language/editor-language-detect'

const MAX_PREVIEW_MODELS = 8
const previewModels = new Map<string, Monaco.editor.ITextModel>()
const modelInstanceIds = new WeakMap<Monaco.editor.ITextModel, number>()
let nextModelInstanceId = 1

/** Monotonic identity per Monaco model instance so original/modified diff panes never collide. */
export function getNavigationModelInstanceId(model: Monaco.editor.ITextModel): number {
  const existing = modelInstanceIds.get(model)
  if (existing !== undefined) {
    return existing
  }
  const id = nextModelInstanceId
  nextModelInstanceId += 1
  modelInstanceIds.set(model, id)
  return id
}

/** Ensures a bounded LRU preview model exists so Monaco Peek Definition never hits `Model not found`. */
export function ensureNavigationPreviewModel(
  monaco: typeof Monaco,
  uri: Monaco.Uri,
  content: string,
  relativePath: string
): void {
  const key = uri.toString()
  const existing = monaco.editor.getModel(uri)
  if (existing) {
    if (previewModels.has(key) && !existing.isDisposed() && existing.getValue() !== content) {
      existing.setValue(content)
    }
    return
  }
  if (previewModels.size >= MAX_PREVIEW_MODELS) {
    const oldestEntry = previewModels.entries().next().value
    if (oldestEntry) {
      previewModels.delete(oldestEntry[0])
      if (!oldestEntry[1].isDisposed()) {
        oldestEntry[1].dispose()
      }
    }
  }
  previewModels.set(key, monaco.editor.createModel(content, detectLanguage(relativePath), uri))
}

export function disposeNavigationPreviewModels(): void {
  for (const preview of previewModels.values()) {
    if (!preview.isDisposed()) {
      preview.dispose()
    }
  }
  previewModels.clear()
}
