import type { editor } from 'monaco-editor'
import type { EditorModelRegistryBridge } from '@/lib/editor/monaco/editor-model-registry'
import {
  editorPlacementIndex,
  openFileIndex
} from '@/store/slices/editor/tabs/workspace-editor-files'
import type { ViewStateStore } from './editor-view-state-owners'
import {
  getDiffViewerModelKey,
  hasDiffViewerModelPaths,
  recallDiffViewerModelPaths,
  type DisposableMonacoModel
} from '../../diff/monaco-view/diff-monaco-model-disposal'
import type { ClosedEditorTab } from './closed-editor-tab-disposal'

export type RetainedModel = {
  files: Map<string, ClosedEditorTab>
  canReleaseDiffTab?: (state: ViewStateStore) => boolean
  detach: { dispose(): void }
  dispose: { dispose(): void }
}

/** Tracks attached Monaco models whose closed tabs must wait until unmount detaches them before disposal. */
export function createRetainedEditorModelTracker(
  ownerKey: (file: ClosedEditorTab) => string,
  schedule: () => void,
  getRegistry: EditorModelRegistryBridge['get']
) {
  const retainedModels = new Map<editor.ITextModel, RetainedModel>()

  const release = (model: editor.ITextModel): void => {
    const retained = retainedModels.get(model)
    if (!retained) {
      return
    }
    retainedModels.delete(model)
    retained.detach.dispose()
    retained.dispose.dispose()
    retained.files.clear()
  }

  const track = (model: editor.ITextModel): RetainedModel => {
    let retained = retainedModels.get(model)
    if (!retained) {
      retained = {
        files: new Map(),
        detach: model.onDidChangeAttached(schedule),
        dispose: model.onWillDispose(() => release(model))
      }
      retainedModels.set(model, retained)
    }
    return retained
  }

  const retain = (candidate: DisposableMonacoModel, file: ClosedEditorTab): void => {
    const registry = getRegistry()
    const model = registry?.editor.getModel(registry.Uri.parse(candidate.uri.toString()))
    if (model && model === candidate) {
      track(model).files.set(ownerKey(file), file)
    }
  }

  // Closing one split retires its exact pair without sweeping the sibling's models.
  const retainDiffTab = (id: string, tabId: string): void => {
    const registry = getRegistry()
    if (!registry || !hasDiffViewerModelPaths(id)) {
      return
    }
    const paths = recallDiffViewerModelPaths(id, getDiffViewerModelKey(id, tabId))
    if (!paths) {
      return
    }
    const canRelease = (state: ViewStateStore): boolean => {
      const live = openFileIndex(state.openFiles).get(id)
      const tabs = editorPlacementIndex(state.unifiedTabsByWorktree).tabIdsByEntityId.get(id)
      return Boolean(live && !live.isDirty && tabs && !tabs.has(tabId))
    }
    for (const path of [paths.originalModelPath, paths.modifiedModelPath]) {
      const model = registry.editor.getModel(registry.Uri.parse(path))
      if (model) {
        track(model).canReleaseDiffTab = canRelease
        schedule()
      }
    }
  }

  const clear = (): void => {
    for (const model of retainedModels.keys()) {
      release(model)
    }
  }

  return { retainedModels, release, retain, retainDiffTab, clear }
}
