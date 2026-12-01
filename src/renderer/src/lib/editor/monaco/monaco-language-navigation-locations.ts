import type * as Monaco from 'monaco-editor'
import { StandaloneServices } from 'monaco-editor/esm/vs/editor/standalone/browser/standaloneServices.js'
import { ICodeEditorService } from 'monaco-editor/esm/vs/editor/browser/services/codeEditorService.js'
import { useAppStore } from '@/store/index'
import { captureLinkOpenIntent } from '@/lib/links/placement/link-open-intent'
import { scheduleEditorLineReveal } from '@/store/slices/editor/focus/editor-focus-reveal'
import { EDITOR_FOCUS_REQUEST_TTL_MS } from '@/store/slices/editor/types/pending-editor-reveal'
import { toEditorModelUri } from '@/components/editor/model-lifetime/identity/editor-model-uri'
import {
  resolveEditorModelOwner,
  resolvedEditorModelOwnerKey
} from '@/components/editor/model-lifetime/identity/editor-model-owner'
import { detectLanguage } from '../../../../../shared/editor-language/editor-language-detect'
import type {
  LanguageNavigationDocument,
  LanguageNavigationLocation
} from '../../../../../shared/language-navigation/language-navigation-contract'
import {
  findMonacoLanguageNavigationEditor,
  findOpenNavigationModelFile,
  getMonacoLanguageNavigationView,
  isMonacoLanguageNavigationTargetCurrent,
  resolveMonacoLanguageNavigationTarget,
  type MonacoLanguageNavigationScope,
  type MonacoLanguageNavigationTarget
} from './monaco-language-navigation-scope'

import { installMonacoLanguageNavigationPreview } from './monaco-language-navigation-preview'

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

export function installMonacoLanguageNavigationLocations(monaco: typeof Monaco): {
  toLocations: (
    scope: MonacoLanguageNavigationScope,
    sourceModel: Monaco.editor.ITextModel,
    locations: readonly LanguageNavigationLocation[],
    documents: ReadonlyMap<string, LanguageNavigationDocument>
  ) => Monaco.languages.Location[]
  dispose(): void
} {
  // Monaco passes the original URI object to Peek and the opener. Its scope stays with that result.
  const targets = new WeakMap<Monaco.Uri, MonacoLanguageNavigationTarget>()
  const hasCurrentRange = (
    resource: Monaco.Uri,
    target: MonacoLanguageNavigationTarget
  ): boolean => {
    if (!isMonacoLanguageNavigationTargetCurrent(target)) {
      return false
    }
    const state = useAppStore.getState()
    const file = findOpenNavigationModelFile(state, resource.toString())
    const draft = file ? state.editorDrafts[file.id] : undefined
    if (!target.snapshot) {
      return draft === undefined
    }
    const model = monaco.editor.getModel(resource)
    return (model?.getValue() ?? draft) === target.snapshot.text
  }

  const disposePreview = installMonacoLanguageNavigationPreview(monaco, targets, hasCurrentRange)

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
        !hasCurrentRange(resource, target)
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
                canApply: () => {
                  if (cancelPendingOpen !== cancel) {
                    return false
                  }
                  const hasTab = (
                    useAppStore.getState().unifiedTabsByWorktree[worktreeId] ?? []
                  ).some((tab) => tab.id === shown.viewStateId && tab.entityId === shown.fileId)
                  if (!hasTab || !hasCurrentRange(resource, target)) {
                    cancel()
                    return false
                  }
                  return true
                },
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
    toLocations: (scope, sourceModel, locations, documents) => {
      const validResources = new Map<string, Monaco.Uri | undefined>()
      return locations.flatMap(({ relativePath, range }) => {
        if (!validResources.has(relativePath)) {
          const target = resolveMonacoLanguageNavigationTarget(scope, relativePath)
          let resource: Monaco.Uri | undefined
          if (target) {
            const uri = monaco.Uri.parse(
              relativePath === scope.relativePath
                ? sourceModel.uri.toString()
                : toEditorModelUri(target.filePath, scope.ownerKey)
            )
            const resultTarget = { ...target, snapshot: documents.get(relativePath) }
            if (hasCurrentRange(uri, resultTarget)) {
              targets.set(uri, resultTarget)
              resource = uri
            }
          }
          validResources.set(relativePath, resource)
        }
        const uri = validResources.get(relativePath)
        return uri
          ? [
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
          : []
      })
    },
    dispose: () => {
      cancelPendingOpen?.()
      opener.dispose()
      disposePreview()
    }
  }
}
