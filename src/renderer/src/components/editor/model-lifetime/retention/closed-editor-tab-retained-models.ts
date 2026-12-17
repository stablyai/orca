import type { editor } from 'monaco-editor'
import type { DisposableMonacoModel } from '../../diff/monaco-view/diff-monaco-model-disposal'
import type { ClosedEditorTab } from './closed-editor-tab-disposal'

export type RetainedModel = {
  files: Map<string, ClosedEditorTab>
  detach: { dispose(): void }
  dispose: { dispose(): void }
}

/** Tracks attached Monaco models whose closed tabs must wait until unmount detaches them before disposal. */
export function createRetainedEditorModelTracker(
  ownerKey: (file: ClosedEditorTab) => string,
  schedule: () => void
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

  const retain = (
    getModel: (uriString: string) => editor.ITextModel | null,
    candidate: DisposableMonacoModel,
    file: ClosedEditorTab
  ): void => {
    const model = getModel(candidate.uri.toString())
    if (!model || model !== candidate) {
      return
    }
    let retained = retainedModels.get(model)
    if (!retained) {
      retained = {
        files: new Map(),
        detach: model.onDidChangeAttached(schedule),
        dispose: model.onWillDispose(() => release(model))
      }
      retainedModels.set(model, retained)
    }
    retained.files.set(ownerKey(file), file)
  }

  const clear = (): void => {
    for (const model of retainedModels.keys()) {
      release(model)
    }
  }

  return { retainedModels, release, retain, clear }
}
