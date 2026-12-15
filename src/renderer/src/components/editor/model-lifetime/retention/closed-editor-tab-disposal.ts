import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { scrollTopCache } from '@/components/editor/model-lifetime/retention/editor-view-state-cache'
import {
  disposeUnattachedMonacoModelsByPathPrefixes,
  forgetDiffViewerModelPaths,
  getDiffViewerMonacoModelPathPrefixes,
  hasDiffViewerModelPaths,
  type MonacoModelRegistry,
  type DisposableMonacoModel
} from '../../diff/monaco-view/diff-monaco-model-disposal'
import { toEditorModelUri } from '../identity/editor-model-uri'
import {
  isKeptEditorBufferView,
  type EditorBufferKeptRecords
} from '@/store/slices/editor/buffers/editor-buffer-kept'

export type ClosedEditorTab = Pick<OpenFile, 'id' | 'mode' | 'filePath'> & {
  modelOwnerKey?: string
}

// One registry sweep avoids quadratic close-all work.
export function disposeClosedEditorModels(
  monacoRegistry: MonacoModelRegistry,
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
    if (closedFile.mode === 'edit') {
      const model = monacoRegistry.editor.getModel(
        monacoRegistry.Uri.parse(toEditorModelUri(closedFile.filePath, closedFile.modelOwnerKey))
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
/** Closed dirty views retain the model owned by their kept record. */
export function keptClosedEditorTabs<TModel>(
  pending: ReadonlyMap<string, ClosedEditorTab>,
  kept: EditorBufferKeptRecords | undefined,
  modelAt: (uri: string) => TModel | null
): Map<ClosedEditorTab, TModel | null> {
  const result = new Map<ClosedEditorTab, TModel | null>()
  for (const file of pending.values()) {
    if (file.mode === 'edit' && kept && isKeptEditorBufferView(kept, file.id)) {
      result.set(file, modelAt(toEditorModelUri(file.filePath, file.modelOwnerKey)))
    }
  }
  return result
}

export function createFencedMonacoRegistry<
  TModel extends DisposableMonacoModel & { uri: TUri },
  TUri
>(
  registry: {
    Uri: { parse(value: string): TUri; isUri(value: unknown): value is TUri }
    editor: { getModel(uri: TUri): TModel | null }
  },
  models: ReadonlySet<TModel>
): MonacoModelRegistry {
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

export function disposeClosedGitGraphHistory(tabId: string, isStillClosed: () => boolean): void {
  void import('../../git-graph/git-graph-tab-controllers').then(
    ({ disposeGitGraphHistory }) => {
      if (isStillClosed()) {
        disposeGitGraphHistory(tabId)
      }
    },
    () => {}
  )
}
