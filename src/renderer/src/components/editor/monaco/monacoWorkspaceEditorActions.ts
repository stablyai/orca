import { editor as monacoEditor, KeyCode, KeyMod } from 'monaco-editor'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { registerNavigationView } from '@/lib/editor/monaco/monaco-language-navigation-scope'
import { acquireEditorFileOperation } from '@/lib/editor/file-operations/editor-file-operation-owner'
import { useAppStore } from '@/store/index'
import { getEditorModelOwnerKey } from '../model-lifetime/identity/editor-model-owner'
import { toEditorModelUri } from '../model-lifetime/identity/editor-model-uri'
import { hasEditorBytesDraft } from '../save/bytes/editor-bytes-documents'
import { requestProjectFormatter } from '../save/transforms/requestProjectFormatter'

export function installWorkspaceEditorActions(
  editor: monacoEditor.IStandaloneCodeEditor,
  viewStateId: string | undefined,
  fileId: { current: string } | null
): void {
  if (!fileId) {
    return
  }
  registerNavigationView(editor, viewStateId, fileId)

  let running = false
  const id = 'orca.formatDocument'
  const action = editor.addAction({
    id,
    label: translate(
      'components.editor.projectFormatter.action',
      'Format Document with Project Formatter'
    ),
    precondition: '!editorReadonly',
    keybindings: [KeyMod.Shift | KeyMod.Alt | KeyCode.KeyF],
    keybindingContext: 'editorTextFocus',
    contextMenuGroupId: '1_modification',
    contextMenuOrder: 1.5,
    run: async () => {
      const model = editor.getModel()
      const state = useAppStore.getState()
      const file = state.openFiles.find((entry) => entry.id === fileId.current)
      if (
        running ||
        !model ||
        !file ||
        file.mode !== 'edit' ||
        file.pendingOwnerMigration ||
        file.terminalArtifactGrantId ||
        hasEditorBytesDraft(file.id) ||
        model.uri.toString() !==
          toEditorModelUri(file.filePath, getEditorModelOwnerKey(file, state))
      ) {
        return
      }
      const version = model.getVersionId()
      const text = model.getValue()
      const isCurrent = (): boolean =>
        fileId.current === file.id &&
        !model.isDisposed() &&
        editor.getModel() === model &&
        model.getVersionId() === version &&
        !editor.getOption(monacoEditor.EditorOption.readOnly)

      running = true
      try {
        const operation = acquireEditorFileOperation(useAppStore.getState, file)
        const formatted = await requestProjectFormatter(
          operation.mutationContext(),
          file.filePath,
          text,
          operation.assertCurrent
        )
        if (!isCurrent()) {
          return
        }
        operation.assertCurrent()
        if (formatted.kind === 'skipped') {
          toast.info(
            translate(
              'components.editor.projectFormatter.skipped',
              'This file does not match a formatter in project settings.'
            ),
            { id }
          )
        } else if (formatted.text !== text) {
          editor.pushUndoStop()
          editor.executeEdits(
            id,
            [{ range: model.getFullModelRange(), text: formatted.text }],
            editor.getSelections() ?? undefined
          )
          editor.pushUndoStop()
        }
      } catch (error) {
        if (isCurrent()) {
          toast.error(
            translate(
              'components.editor.projectFormatter.failed',
              'Could not format {{file}}: {{reason}}',
              {
                file: file.relativePath,
                reason: error instanceof Error ? error.message : String(error)
              }
            ),
            { id }
          )
        }
      } finally {
        running = false
      }
    }
  })
  editor.onDidDispose(() => action.dispose())
}
