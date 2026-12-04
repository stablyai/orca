import type * as Monaco from 'monaco-editor'
import { StandaloneServices } from 'monaco-editor/esm/vs/editor/standalone/browser/standaloneServices.js'
import { ITextModelService } from 'monaco-editor/esm/vs/editor/common/services/resolverService.js'
import { useAppStore } from '@/store/index'
import { readRuntimeFilePreview } from '@/runtime/files/reads/runtime-file-read-client'
import { detectLanguage } from '../../../../../shared/editor-language/editor-language-detect'
import {
  findOpenNavigationModelFile,
  type MonacoLanguageNavigationTarget
} from './monaco-language-navigation-scope'

type ModelReference = {
  object: { textEditorModel: Monaco.editor.ITextModel } | null
  dispose(): void
}
type TextModelService = { createModelReference(resource: Monaco.Uri): Promise<ModelReference> }
type PreviewModel = {
  ready: Promise<Monaco.editor.ITextModel>
  owned: boolean
  references: number
}

const unavailablePreview: ModelReference = { object: null, dispose() {} }

const temporaryPreviewModels = new WeakSet<Monaco.editor.ITextModel>()

export function isTemporaryLanguageNavigationPreview(model: Monaco.editor.ITextModel): boolean {
  return temporaryPreviewModels.has(model)
}

export function installMonacoLanguageNavigationPreview(
  monaco: typeof Monaco,
  targets: WeakMap<Monaco.Uri, MonacoLanguageNavigationTarget>,
  hasCurrentRange: (resource: Monaco.Uri, target: MonacoLanguageNavigationTarget) => boolean
): () => void {
  const previewModels = new Map<string, PreviewModel>()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Monaco registers its text model resolver under ITextModelService; the standalone API omits the service type.
  const modelResolver = StandaloneServices.get(ITextModelService) as TextModelService
  const originalModelReference = modelResolver.createModelReference

  const createPreviewModel = async (
    resource: Monaco.Uri,
    target: MonacoLanguageNavigationTarget
  ) => {
    const { scope, filePath } = target
    const state = useAppStore.getState()
    const file = findOpenNavigationModelFile(state, resource.toString())
    const draft = file ? state.editorDrafts[file.id] : undefined
    const result =
      draft === undefined
        ? await readRuntimeFilePreview(
            {
              ...scope.operation.context,
              expectedEnvironmentPairingRevision:
                scope.operation.provenance.generation.runtimePairingRevision
            },
            filePath
          )
        : { content: draft, isBinary: false }
    if (result.isBinary || !hasCurrentRange(resource, target)) {
      throw new Error('Symbol preview is unavailable.')
    }
    // Why: opening the target during the read may already have installed its live buffer.
    const liveModel = monaco.editor.getModel(resource)
    if (liveModel) {
      return { model: liveModel, owned: false }
    }
    const model = monaco.editor.createModel(result.content, detectLanguage(filePath), resource)
    temporaryPreviewModels.add(model)
    return { model, owned: true }
  }

  const resolveModelReference: TextModelService['createModelReference'] = async (resource) => {
    const target = targets.get(resource)
    if (!target) {
      return originalModelReference.call(modelResolver, resource)
    }
    if (!hasCurrentRange(resource, target)) {
      return unavailablePreview
    }
    const key = resource.toString()
    let preview = previewModels.get(key)
    if (!preview) {
      if (monaco.editor.getModel(resource)) {
        const reference = await originalModelReference
          .call(modelResolver, resource)
          .catch(() => unavailablePreview)
        if (!hasCurrentRange(resource, target)) {
          reference.dispose()
          return unavailablePreview
        }
        return reference
      }
      const entry: PreviewModel = {
        owned: false,
        references: 0,
        ready: createPreviewModel(resource, target).then(({ model, owned }) => {
          entry.owned = owned
          return model
        })
      }
      previewModels.set(key, entry)
      preview = entry
    }
    const entry = preview
    entry.references += 1
    try {
      const model = await entry.ready
      let released = false
      const reference: ModelReference = {
        object: { textEditorModel: model },
        dispose: () => {
          if (released) {
            return
          }
          released = true
          entry.references -= 1
          queueMicrotask(() => {
            if (entry.references > 0 || previewModels.get(key) !== entry) {
              return
            }
            previewModels.delete(key)
            const hasTab = findOpenNavigationModelFile(useAppStore.getState(), key)
            if (entry.owned && !hasTab && !model.isDisposed()) {
              model.dispose()
            }
          })
        }
      }
      if (!hasCurrentRange(resource, target)) {
        reference.dispose()
        return unavailablePreview
      }
      return reference
    } catch {
      if (previewModels.get(key) === entry) {
        previewModels.delete(key)
      }
      return unavailablePreview
    }
  }
  modelResolver.createModelReference = resolveModelReference

  return () => {
    if (modelResolver.createModelReference === resolveModelReference) {
      modelResolver.createModelReference = originalModelReference
    }
  }
}
