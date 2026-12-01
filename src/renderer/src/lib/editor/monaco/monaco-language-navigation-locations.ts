import type * as Monaco from 'monaco-editor'
import { StandaloneServices } from 'monaco-editor/esm/vs/editor/standalone/browser/standaloneServices.js'
import { ICodeEditorService } from 'monaco-editor/esm/vs/editor/browser/services/codeEditorService.js'
import { ITextModelService } from 'monaco-editor/esm/vs/editor/common/services/resolverService.js'
import { useAppStore } from '@/store/index'
import { captureLinkOpenIntent } from '@/lib/links/placement/link-open-intent'
import { scheduleEditorLineReveal } from '@/store/slices/editor/focus/editor-focus-reveal'
import { EDITOR_FOCUS_REQUEST_TTL_MS } from '@/store/slices/editor/types/pending-editor-reveal'
import { readRuntimeFilePreview } from '@/runtime/files/reads/runtime-file-read-client'
import { toEditorModelUri } from '@/components/editor/model-lifetime/identity/editor-model-uri'
import {
  getEditorModelOwnerKey,
  resolveEditorModelOwner,
  resolvedEditorModelOwnerKey
} from '@/components/editor/model-lifetime/identity/editor-model-owner'
import type { AppState } from '@/store/types'
import { detectLanguage } from '../../../../../shared/editor-language/editor-language-detect'
import type { LanguageNavigationLocation } from '../../../../../shared/language-navigation/language-navigation-contract'
import {
  findMonacoLanguageNavigationEditor,
  getMonacoLanguageNavigationView,
  isMonacoLanguageNavigationTargetCurrent,
  resolveMonacoLanguageNavigationTarget,
  type MonacoLanguageNavigationScope,
  type MonacoLanguageNavigationTarget
} from './monaco-language-navigation-scope'

type Selection = {
  startLineNumber: number
  startColumn: number
  endLineNumber?: number
  endColumn?: number
}

type CodeEditorOpenHandler = (
  input: { resource: Monaco.Uri; options?: { selection?: Selection; pinned?: boolean } },
  source: Monaco.editor.ICodeEditor | null,
  sideBySide?: boolean
) => Promise<Monaco.editor.ICodeEditor | null>

type ModelReference = { object: { textEditorModel: Monaco.editor.ITextModel }; dispose(): void }
type TextModelService = { createModelReference(resource: Monaco.Uri): Promise<ModelReference> }
type PreviewModel = {
  ready: Promise<Monaco.editor.ITextModel>
  owned: boolean
  references: number
}

const temporaryPreviewModels = new WeakSet<Monaco.editor.ITextModel>()

export function isTemporaryLanguageNavigationPreview(model: Monaco.editor.ITextModel): boolean {
  return temporaryPreviewModels.has(model)
}

function findOpenModelFile(state: AppState, uri: string) {
  return state.openFiles.find(
    (file) =>
      file.mode === 'edit' &&
      toEditorModelUri(file.filePath, getEditorModelOwnerKey(file, state)) === uri
  )
}

export function installMonacoLanguageNavigationLocations(monaco: typeof Monaco): {
  toLocations: (
    scope: MonacoLanguageNavigationScope,
    sourceModel: Monaco.editor.ITextModel,
    locations: readonly LanguageNavigationLocation[]
  ) => Monaco.languages.Location[]
  dispose(): void
} {
  // Monaco passes the original URI object to Peek and the opener. Its scope stays with that result.
  const targets = new WeakMap<Monaco.Uri, MonacoLanguageNavigationTarget>()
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
    const file = findOpenModelFile(state, resource.toString())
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
    if (result.isBinary || !isMonacoLanguageNavigationTargetCurrent(target)) {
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
    if (!isMonacoLanguageNavigationTargetCurrent(target)) {
      throw new Error('Symbol preview is unavailable.')
    }
    const key = resource.toString()
    let preview = previewModels.get(key)
    if (!preview) {
      if (monaco.editor.getModel(resource)) {
        return originalModelReference.call(modelResolver, resource)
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
      return {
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
            const hasTab = findOpenModelFile(useAppStore.getState(), key)
            if (entry.owned && !hasTab && !model.isDisposed()) {
              model.dispose()
            }
          })
        }
      }
    } catch (error) {
      if (previewModels.get(key) === entry) {
        previewModels.delete(key)
      }
      throw error
    }
  }
  modelResolver.createModelReference = resolveModelReference

  let cancelPendingOpen: (() => void) | undefined
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Monaco supplies its code editor service under ICodeEditorService with the navigation handler API.
  const codeEditorService = StandaloneServices.get(ICodeEditorService) as {
    registerCodeEditorOpenHandler(handler: CodeEditorOpenHandler): Monaco.IDisposable
  }
  const opener = codeEditorService.registerCodeEditorOpenHandler(
    async ({ resource, options }, source, sideBySide) => {
      const target = targets.get(resource)
      const sourceView = getMonacoLanguageNavigationView(source)
      if (
        !target ||
        !sourceView ||
        (!sideBySide && source?.getModel()?.uri.toString() === resource.toString()) ||
        !isMonacoLanguageNavigationTargetCurrent(target)
      ) {
        return null
      }
      const { scope, filePath, relativePath } = target
      const { worktreeId } = scope.file
      const state = useAppStore.getState()
      const sourceFile = state.openFiles.find((file) => file.id === sourceView.fileId())
      const intent = captureLinkOpenIntent(state, worktreeId, sourceView.viewStateId, {
        explicitSourceGroup: !sideBySide
      })
      if (
        !intent ||
        !sourceFile ||
        sourceFile.worktreeId !== worktreeId ||
        resolvedEditorModelOwnerKey(resolveEditorModelOwner(sourceFile, state)) !== scope.ownerKey
      ) {
        return null
      }

      const language = detectLanguage(filePath)
      const selection = options?.selection
      cancelPendingOpen?.()
      return new Promise((resolve) => {
        const finish = (editor: Monaco.editor.ICodeEditor | null): void => {
          clearTimeout(expiry)
          if (cancelPendingOpen === cancel) {
            cancelPendingOpen = undefined
          }
          resolve(editor)
        }
        const cancel = (): void => finish(null)
        const expiry = setTimeout(cancel, EDITOR_FOCUS_REQUEST_TTL_MS)
        cancelPendingOpen = cancel

        const opened = state.openFileForLink(
          {
            filePath,
            relativePath,
            worktreeId,
            language,
            mode: 'edit',
            runtimeEnvironmentId: scope.operation.provenance.generation.route.runtimeEnvironmentId,
            operationProvenance: scope.operation.provenance
          },
          options?.pinned ? { preview: false } : undefined,
          intent,
          (shown) => {
            if (!shown || cancelPendingOpen !== cancel) {
              finish(null)
              return
            }
            if (language === 'markdown') {
              useAppStore.getState().setMarkdownViewMode(shown.fileId, 'source')
            }
            scheduleEditorLineReveal(
              useAppStore.getState,
              filePath,
              selection?.startLineNumber ?? 1,
              selection?.startColumn ?? 1,
              shown.fileId,
              {
                viewStateId: shown.viewStateId,
                canApply: () =>
                  cancelPendingOpen === cancel &&
                  isMonacoLanguageNavigationTargetCurrent(target) &&
                  (useAppStore.getState().unifiedTabsByWorktree[worktreeId] ?? []).some(
                    (tab) => tab.id === shown.viewStateId && tab.entityId === shown.fileId
                  ),
                onApplied: () => {
                  const editor = findMonacoLanguageNavigationEditor(shown.viewStateId, shown.fileId)
                  if (
                    editor &&
                    selection &&
                    selection.endLineNumber !== undefined &&
                    selection.endColumn !== undefined
                  ) {
                    editor.setSelection({
                      ...selection,
                      endLineNumber: selection.endLineNumber,
                      endColumn: selection.endColumn
                    })
                  }
                  finish(editor)
                }
              }
            )
          }
        )
        if (!opened) {
          finish(null)
        }
      })
    }
  )

  return {
    toLocations: (scope, sourceModel, locations) =>
      locations.flatMap(({ relativePath, range }) => {
        const target = resolveMonacoLanguageNavigationTarget(scope, relativePath)
        if (!target) {
          return []
        }
        const uri = monaco.Uri.parse(
          relativePath === scope.relativePath
            ? sourceModel.uri.toString()
            : toEditorModelUri(target.filePath, scope.ownerKey)
        )
        targets.set(uri, target)
        return [
          {
            uri,
            range: new monaco.Range(
              range.start.line + 1,
              range.start.character + 1,
              range.end.line + 1,
              range.end.character + 1
            )
          }
        ]
      }),
    dispose: () => {
      cancelPendingOpen?.()
      opener.dispose()
      if (modelResolver.createModelReference === resolveModelReference) {
        modelResolver.createModelReference = originalModelReference
      }
    }
  }
}
