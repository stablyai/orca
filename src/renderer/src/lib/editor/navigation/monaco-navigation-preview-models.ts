import type * as Monaco from 'monaco-editor'
import { BYTE_ORDER_MARK, hasByteOrderMark } from '#shared/text/byte-order-mark'
import { detectLanguage } from '#shared/editor-language/editor-language-detect'
import { mapWithBoundedConcurrency } from './definition-candidate-ranking'
import { MAX_PARSE_BYTES } from './tree-sitter-runtime'

const MAX_PREVIEW_MODELS = 30
const PREVIEW_READ_CONCURRENCY = 6

const previewModels = new Map<string, Monaco.editor.ITextModel>()
const modelInstanceIds = new WeakMap<Monaco.editor.ITextModel, number>()
let nextModelInstanceId = 1

/** Assigns a stable, unique runtime id per Monaco model instance (isolates original/modified diff panes). */
export function getNavigationModelInstanceId(model: Monaco.editor.ITextModel): number {
  const existing = modelInstanceIds.get(model)
  if (existing !== undefined) {
    return existing
  }
  const assigned = nextModelInstanceId
  nextModelInstanceId += 1
  modelInstanceIds.set(model, assigned)
  return assigned
}

/** Ensures a bounded read-only Monaco preview model exists so Peek Definitions / References can render code. */
export function ensureNavigationPreviewModel(
  monaco: typeof Monaco,
  uri: Monaco.Uri,
  content: string,
  relativePath: string,
  protectedUris?: ReadonlySet<string>
): void {
  if (content.length > MAX_PARSE_BYTES) {
    return
  }
  // A remaining U+FEFF is text. Monaco consumes one leading marker on createModel and setValue.
  const modelText = hasByteOrderMark(content) ? BYTE_ORDER_MARK + content : content
  const key = uri.toString()
  const existing = monaco.editor.getModel(uri)
  if (existing) {
    if (previewModels.has(key)) {
      // Refresh recency for true LRU eviction order.
      previewModels.delete(key)
      previewModels.set(key, existing)
      if (!existing.isAttachedToEditor() && existing.getValue() !== content) {
        existing.setValue(modelText)
      }
    }
    return
  }

  // Only evict unattached models so active Peek widgets never lose models or leak orphans.
  if (previewModels.size >= MAX_PREVIEW_MODELS) {
    for (const [candidateKey, candidateModel] of previewModels) {
      if (protectedUris?.has(candidateKey)) {
        continue
      }
      if (candidateModel.isDisposed()) {
        previewModels.delete(candidateKey)
        continue
      }
      if (candidateModel.isAttachedToEditor()) {
        continue
      }
      previewModels.delete(candidateKey)
      candidateModel.dispose()
      if (previewModels.size < MAX_PREVIEW_MODELS) {
        break
      }
    }
  }

  const language = detectLanguage(relativePath)
  const created = monaco.editor.createModel(modelText, language, uri)
  previewModels.set(key, created)
}

export function disposeNavigationPreviewModels(): void {
  for (const model of previewModels.values()) {
    if (model.isDisposed()) {
      continue
    }
    if (!model.isAttachedToEditor()) {
      model.dispose()
    } else {
      const sub = model.onDidChangeAttached(() => {
        if (!model.isDisposed() && !model.isAttachedToEditor()) {
          sub.dispose()
          model.dispose()
        }
      })
    }
  }
  previewModels.clear()
}

/** Hydrates bounded Monaco preview models in parallel so Peek Definitions / References show live source. */
export async function hydrateCrossFilePreviewModels(
  monaco: typeof Monaco,
  targets: readonly { filePath: string; relativePath: string; uri: Monaco.Uri }[],
  readCache: ReadonlyMap<string, string>,
  readFile: (filePath: string) => Promise<{ content: string; isBinary?: boolean } | null>,
  isCancelled: () => boolean
): Promise<void> {
  const uniqueByUri = new Map<string, { filePath: string; relativePath: string; uri: Monaco.Uri }>()
  for (const target of targets) {
    const key = target.uri.toString()
    if (!uniqueByUri.has(key) && uniqueByUri.size < MAX_PREVIEW_MODELS) {
      uniqueByUri.set(key, target)
    }
  }
  const protectedUris = new Set(uniqueByUri.keys())
  const fetched = await mapWithBoundedConcurrency(
    [...uniqueByUri.values()],
    PREVIEW_READ_CONCURRENCY,
    async (target) => {
      if (isCancelled()) {
        return null
      }
      const cached = readCache.get(target.filePath)
      if (cached !== undefined) {
        return { target, content: cached }
      }
      const read = await readFile(target.filePath).catch(() => null)
      if (!read || read.isBinary || read.content.length > MAX_PARSE_BYTES) {
        return null
      }
      return { target, content: read.content }
    }
  )
  if (isCancelled()) {
    return
  }
  for (const item of fetched) {
    if (item) {
      ensureNavigationPreviewModel(
        monaco,
        item.target.uri,
        item.content,
        item.target.relativePath,
        protectedUris
      )
    }
  }
}
