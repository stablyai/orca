import type * as Monaco from 'monaco-editor'
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { acquireEditorFileOperation } from '@/lib/editor/file-operations/editor-file-operation-owner'
import { assertEditorFileOwnerCurrent } from '@/lib/editor/file-operations/editor-file-child-owner'
import { getRelativePathInsideRoot, joinPath } from '@/lib/path'
import { toEditorModelUri } from '@/components/editor/model-lifetime/identity/editor-model-uri'
import {
  getEditorModelOwnerKey,
  resolveEditorModelOwner,
  resolvedEditorModelOwnerKey
} from '@/components/editor/model-lifetime/identity/editor-model-owner'
import {
  isLanguageNavigationRelativePath,
  type LanguageNavigationDocument
} from '../../../../../shared/language-navigation/language-navigation-contract'

type NavigationView = { fileId: () => string; viewStateId: string }

const navigationViews = new Map<Monaco.editor.ICodeEditor, NavigationView>()

export function registerNavigationView(
  editor: Monaco.editor.ICodeEditor,
  viewStateId: string | undefined,
  fileId: { current: string } | null
): void {
  if (viewStateId && fileId) {
    navigationViews.set(editor, { viewStateId, fileId: () => fileId.current })
    editor.onDidDispose(() => navigationViews.delete(editor))
  }
}

export function getMonacoLanguageNavigationView(
  editor: Monaco.editor.ICodeEditor | null
): NavigationView | undefined {
  return editor ? navigationViews.get(editor) : undefined
}

export function findMonacoLanguageNavigationEditor(
  viewStateId: string,
  fileId: string
): Monaco.editor.ICodeEditor | null {
  for (const [editor, view] of navigationViews) {
    if (view.viewStateId === viewStateId && view.fileId() === fileId) {
      return editor
    }
  }
  return null
}

export type MonacoLanguageNavigationScope = {
  file: OpenFile
  workspacePath: string
  relativePath: string
  ownerKey: string
  operation: ReturnType<typeof acquireEditorFileOperation>
}

function activeModelFile(state: AppState, model: Monaco.editor.ITextModel): OpenFile | undefined {
  const modelUri = model.uri.toString()
  const candidates = state.openFiles.filter(
    (file) =>
      file.mode === 'edit' &&
      !file.pendingOwnerMigration &&
      !file.terminalArtifactGrantId &&
      toEditorModelUri(file.filePath, getEditorModelOwnerKey(file, state)) === modelUri
  )
  for (const [editor, view] of navigationViews) {
    if (editor.getModel() === model && editor.hasWidgetFocus()) {
      return candidates.find((file) => file.id === view.fileId())
    }
  }
  return (
    candidates.find((file) => file.id === state.activeFileId) ??
    (candidates.length === 1 ? candidates[0] : undefined)
  )
}

export function getMonacoLanguageNavigationScope(
  model: Monaco.editor.ITextModel
): MonacoLanguageNavigationScope | undefined {
  const state = useAppStore.getState()
  const file = activeModelFile(state, model)
  if (!file) {
    return
  }
  try {
    const operation = acquireEditorFileOperation(useAppStore.getState, file)
    const { worktreePath, connectionId, target } = operation.context
    const relativePath = getRelativePathInsideRoot(file.filePath, worktreePath)
    const ownerKey = resolvedEditorModelOwnerKey(resolveEditorModelOwner(operation.file, state))
    if (
      !worktreePath ||
      !relativePath ||
      !isLanguageNavigationRelativePath(relativePath) ||
      ownerKey === null ||
      connectionId ||
      (target.kind === 'environment' &&
        operation.provenance.generation.runtimePairingRevision === undefined)
    ) {
      return
    }
    return { file: operation.file, workspacePath: worktreePath, relativePath, ownerKey, operation }
  } catch {
    // The editor can outlive the host that owned it.
    return undefined
  }
}

export function captureMonacoLanguageNavigationDocuments(
  scope: MonacoLanguageNavigationScope,
  model: Monaco.editor.ITextModel,
  monaco: typeof Monaco,
  languageForPath: (path: string) => string | undefined,
  sourceLanguage: string
): LanguageNavigationDocument[] {
  const state = useAppStore.getState()
  const documents = new Map<string, LanguageNavigationDocument>([
    [
      scope.relativePath,
      {
        relativePath: scope.relativePath,
        languageId: sourceLanguage,
        version: model.getVersionId(),
        text: model.getValue()
      }
    ]
  ])
  for (const file of state.openFiles) {
    const draft = state.editorDrafts[file.id]
    const languageId = languageForPath(file.filePath)
    if (
      draft === undefined ||
      !languageId ||
      file.mode !== 'edit' ||
      file.worktreeId !== scope.file.worktreeId ||
      file.pendingOwnerMigration ||
      getEditorModelOwnerKey(file, state) !== scope.ownerKey
    ) {
      continue
    }
    const relativePath = getRelativePathInsideRoot(file.filePath, scope.workspacePath)
    if (
      !relativePath ||
      !isLanguageNavigationRelativePath(relativePath) ||
      documents.has(relativePath)
    ) {
      continue
    }
    try {
      assertEditorFileOwnerCurrent(state, file, scope.operation.provenance)
    } catch {
      continue
    }
    const draftModel = monaco.editor.getModel(
      monaco.Uri.parse(toEditorModelUri(file.filePath, scope.ownerKey))
    )
    documents.set(relativePath, {
      relativePath,
      languageId,
      version: draftModel?.getVersionId() ?? 0,
      text: draftModel?.getValue() ?? draft
    })
  }
  return [...documents.values()]
}

export type MonacoLanguageNavigationTarget = {
  scope: MonacoLanguageNavigationScope
  filePath: string
  relativePath: string
}

export function resolveMonacoLanguageNavigationTarget(
  scope: MonacoLanguageNavigationScope,
  relativePath: string
): MonacoLanguageNavigationTarget | undefined {
  if (isLanguageNavigationRelativePath(relativePath)) {
    const filePath = joinPath(scope.workspacePath, relativePath)
    const target = { scope, filePath, relativePath }
    if (isMonacoLanguageNavigationTargetCurrent(target)) {
      return target
    }
  }
  return undefined
}

export function isMonacoLanguageNavigationTargetCurrent({
  scope,
  filePath
}: MonacoLanguageNavigationTarget): boolean {
  try {
    scope.operation.assertAuthorityCurrent()
    assertEditorFileOwnerCurrent(
      useAppStore.getState(),
      { worktreeId: scope.file.worktreeId, filePath },
      scope.operation.provenance
    )
    return true
  } catch {
    return false
  }
}
