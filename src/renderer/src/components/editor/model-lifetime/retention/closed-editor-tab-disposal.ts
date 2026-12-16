import type { OpenFile } from '@/store/slices/editor/types/open-file'
import {
  scrollTopCache,
  unpinEditorViewStateOwner
} from '@/components/editor/model-lifetime/retention/editor-view-state-cache'
import {
  createModelPathPrefixMatcher,
  disposeUnattachedMonacoModelsByPathPrefixes,
  forgetDiffViewerModelPaths,
  getDiffViewerMonacoModelPathPrefixes,
  hasDiffViewerModelPaths,
  type MonacoModelRegistry,
  type DisposableMonacoModel
} from '../../diff/monaco-view/diff-monaco-model-disposal'
import { toEditorModelUriWith, type EditorModelUriFactory } from '../identity/editor-model-uri-core'
import {
  isKeptEditorBufferView,
  type EditorBufferKeptRecords
} from '@/store/slices/editor/buffers/editor-buffer-kept'

export type ClosedEditorTab = Pick<OpenFile, 'id' | 'mode' | 'filePath'> & {
  modelOwnerKey?: string
}

type ClosedEditorMonacoRegistry = MonacoModelRegistry & {
  Uri: MonacoModelRegistry['Uri'] & EditorModelUriFactory
}

// One registry sweep avoids quadratic close-all work.
export function disposeClosedEditorModels(
  monacoRegistry: ClosedEditorMonacoRegistry,
  closedFiles: readonly ClosedEditorTab[],
  onAttachedModel?: (model: DisposableMonacoModel, file: ClosedEditorTab) => void,
  isStillClosed: (file: ClosedEditorTab) => boolean = () => true
): void {
  if (closedFiles.length === 0) {
    return
  }

  const diffFilesByPrefix = new Map<string, ClosedEditorTab>()
  const sweepDiffModels = (owner: ClosedEditorTab): void => {
    if (!isStillClosed(owner)) {
      return
    }
    forgetDiffViewerModelPaths(owner.id)
    unpinEditorViewStateOwner(owner.id)
    const { originalModelPathPrefix, modifiedModelPathPrefix } =
      getDiffViewerMonacoModelPathPrefixes(owner.id)
    diffFilesByPrefix.set(originalModelPathPrefix, owner)
    diffFilesByPrefix.set(modifiedModelPathPrefix, owner)
  }
  for (const closedFile of closedFiles) {
    if (closedFile.mode === 'edit' && hasDiffViewerModelPaths(closedFile.id)) {
      // Changes mode gives edit tabs diff models too; a live tab with this ID still owns them.
      sweepDiffModels({ id: closedFile.id, mode: 'diff', filePath: closedFile.filePath })
    }
    if (!isStillClosed(closedFile)) {
      continue
    }
    unpinEditorViewStateOwner(closedFile.id)
    if (closedFile.mode === 'edit' || closedFile.mode === 'agent-reply') {
      const model = monacoRegistry.editor.getModel(
        monacoRegistry.Uri.parse(
          toEditorModelUriWith(monacoRegistry.Uri, closedFile.filePath, closedFile.modelOwnerKey)
        )
      )
      if (model?.isAttachedToEditor()) {
        onAttachedModel?.(model, closedFile)
      } else {
        model?.dispose()
      }
    } else if (closedFile.mode === 'diff') {
      sweepDiffModels(closedFile)
    }
  }

  disposeUnattachedMonacoModelsByPathPrefixes(
    monacoRegistry,
    [...diffFilesByPrefix.keys()],
    (model, prefix) => {
      const file = diffFilesByPrefix.get(prefix)
      if (file) {
        onAttachedModel?.(model, file)
      }
    },
    (prefix) => {
      const file = diffFilesByPrefix.get(prefix)
      return file !== undefined && isStillClosed(file)
    }
  )
}

/** Closed dirty views retain both their edit model and any captured diff models owned by that kept tab ID. */
export function keptClosedEditorTabs<TModel extends Pick<DisposableMonacoModel, 'uri'>>(
  pending: ReadonlyMap<string, ClosedEditorTab>,
  kept: EditorBufferKeptRecords | undefined,
  Uri: EditorModelUriFactory,
  modelAt: (uri: string) => TModel | null,
  candidateModels: ReadonlySet<TModel> = new Set()
): Map<ClosedEditorTab, TModel[]> {
  const result = new Map<ClosedEditorTab, TModel[]>()
  if (!kept) {
    return result
  }
  const modelsByPrefix = new Map<string, TModel[]>()
  for (const file of pending.values()) {
    if (!isKeptEditorBufferView(kept, file.id)) {
      continue
    }
    if (file.mode === 'edit') {
      const editModel = modelAt(toEditorModelUriWith(Uri, file.filePath, file.modelOwnerKey))
      result.set(file, editModel ? [editModel] : [])
    } else if (file.mode === 'diff') {
      const { originalModelPathPrefix, modifiedModelPathPrefix } =
        getDiffViewerMonacoModelPathPrefixes(file.id)
      const diffModels: TModel[] = []
      modelsByPrefix.set(originalModelPathPrefix, diffModels)
      modelsByPrefix.set(modifiedModelPathPrefix, diffModels)
      result.set(file, diffModels)
    }
  }
  if (modelsByPrefix.size > 0) {
    const matchPrefix = createModelPathPrefixMatcher(modelsByPrefix.keys())
    for (const candidate of candidateModels) {
      const prefix = matchPrefix(candidate.uri)
      if (prefix !== undefined) {
        modelsByPrefix.get(prefix)?.push(candidate)
      }
    }
  }
  return result
}

export function createFencedMonacoRegistry<
  TModel extends DisposableMonacoModel & { uri: TUri },
  TUri
>(
  registry: {
    Uri: EditorModelUriFactory & {
      parse(value: string): TUri
      isUri(value: unknown): value is TUri
    }
    editor: { getModel(uri: TUri): TModel | null }
  },
  models: ReadonlySet<TModel>
): ClosedEditorMonacoRegistry {
  return {
    Uri: registry.Uri,
    editor: {
      getModel(uri) {
        if (!registry.Uri.isUri(uri)) {
          return null
        }
        const model = registry.editor.getModel(uri)
        return model && models.has(model) ? model : null
      },
      getModels: () => [...models].filter((model) => registry.editor.getModel(model.uri) === model)
    }
  }
}

export function disposeClosedCheckDetailsReadingCache(
  closedFiles: readonly ClosedEditorTab[],
  isStillClosed: (file: ClosedEditorTab) => boolean = () => true
): void {
  for (const closedFile of closedFiles) {
    if (closedFile.mode !== 'check-details' || !isStillClosed(closedFile)) {
      continue
    }
    for (const key of scrollTopCache.keys()) {
      if (key.startsWith(`${closedFile.id}::`)) {
        scrollTopCache.delete(key)
      }
    }
  }
}

export function closedEditorTabOwnerKey(file: ClosedEditorTab): string {
  return JSON.stringify([file.id, file.mode, file.filePath, file.modelOwnerKey])
}
