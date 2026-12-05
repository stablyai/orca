import type * as Monaco from 'monaco-editor'
import { detectLanguage } from '../../../../../shared/editor-language/editor-language-detect'
import { getRelativePathInsideRoot } from '@/lib/path'
import { useAppStore } from '@/store'
import { getEditorModelOwnerKey } from '../model-lifetime/identity/editor-model-owner'
import { toEditorModelUri } from '../model-lifetime/identity/editor-model-uri'

export function installMonacoEditorOpener(monaco: typeof Monaco): () => void {
  const registration = monaco.editor.registerEditorOpener({
    openCodeEditor: (source, resource, selectionOrPosition) => {
      const state = useAppStore.getState()
      const sourceUri = source.getModel()?.uri.toString()
      if (!sourceUri || !monaco.editor.getModel(resource)) {
        return false
      }
      const sourceFile = state.openFiles.find(
        (file) =>
          file.mode === 'edit' &&
          toEditorModelUri(file.filePath, getEditorModelOwnerKey(file, state)) === sourceUri
      )
      if (!sourceFile) {
        return false
      }
      const ownerKey = getEditorModelOwnerKey(sourceFile, state)
      const resourcePath = resource.fsPath
      if (toEditorModelUri(resourcePath, ownerKey) !== resource.toString()) {
        return false
      }
      const existing = state.openFiles.find(
        (file) =>
          file.mode === 'edit' &&
          file.worktreeId === sourceFile.worktreeId &&
          toEditorModelUri(file.filePath, ownerKey) === resource.toString()
      )
      const root = state.getKnownWorktreeById(sourceFile.worktreeId)?.path
      const position = selectionOrPosition
        ? 'lineNumber' in selectionOrPosition
          ? {
              lineNumber: selectionOrPosition.lineNumber,
              column: selectionOrPosition.column
            }
          : {
              lineNumber: selectionOrPosition.startLineNumber,
              column: selectionOrPosition.startColumn
            }
        : { lineNumber: 1, column: 1 }
      state.navigateTo(sourceFile.worktreeId, existing?.filePath ?? resourcePath, position, {
        file: existing
          ? {
              relativePath: existing.relativePath,
              language: existing.language,
              runtimeEnvironmentId: existing.runtimeEnvironmentId,
              externalSshTargetId: existing.externalSshTargetId,
              operationProvenance: existing.operationProvenance
            }
          : {
              relativePath: getRelativePathInsideRoot(resourcePath, root ?? null) ?? resourcePath,
              language: detectLanguage(resourcePath),
              runtimeEnvironmentId: sourceFile.runtimeEnvironmentId,
              externalSshTargetId: sourceFile.externalSshTargetId,
              operationProvenance: sourceFile.operationProvenance
            }
      })
      return true
    }
  })
  return () => registration.dispose()
}
