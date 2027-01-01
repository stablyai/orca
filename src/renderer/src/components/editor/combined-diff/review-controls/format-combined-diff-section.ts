import type React from 'react'
import type { editor as monacoEditor } from 'monaco-editor'
import { useAppStore } from '@/store'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import { diffModelText } from '../../diff/monaco-view/diff-model-file-text'
import { diffSectionHasBom, type DiffSection } from '../../diff/sections/diff-section-types'
import { syncContentUpdate } from '../../model-lifetime/buffer-text/monaco-content-sync'
import type { EditorSaveTrigger } from '../../save/queue/editor-save-disk-precondition'
import { formatTextOnSave } from '../../save/transforms/editor-format-on-save'

/** Formats a section's text for its save and shows the result. Null when the save must not go on. */
export async function formatCombinedDiffSection({
  viewId,
  section,
  absolutePath,
  context,
  trigger,
  typed,
  modifiedEditor,
  editorText,
  assertCurrent,
  onProvenRuntime,
  isAutoSaveBlocked,
  setSections
}: {
  viewId: string
  section: DiffSection
  absolutePath: string
  context: RuntimeFileOperationArgs
  trigger: EditorSaveTrigger
  typed: string
  modifiedEditor: monacoEditor.IStandaloneCodeEditor | undefined
  /** The file text the editor shows now; undefined without an editor. */
  editorText: () => string | undefined
  assertCurrent: (provenRuntimeId?: string) => void
  onProvenRuntime: (runtimeId: string) => void
  isAutoSaveBlocked: () => boolean
  setSections: React.Dispatch<React.SetStateAction<DiffSection[]>>
}): Promise<string | null> {
  if (isAutoSaveBlocked()) {
    return null
  }
  const formatted = await formatTextOnSave(
    useAppStore.getState,
    {
      id: `${viewId}:${section.path}`,
      filePath: absolutePath,
      relativePath: section.path
    },
    context,
    trigger,
    typed,
    assertCurrent,
    onProvenRuntime
  )
  // Why before the editor changes: its edit listener would mark the text as typed after the Discard.
  if (isAutoSaveBlocked()) {
    return null
  }
  if (formatted === null || formatted === typed) {
    return typed
  }
  const shown = editorText()
  if (shown === undefined) {
    setSections((prev) =>
      prev.map((s) =>
        s.key === section.key && s.operation === section.operation && s.modifiedContent === typed
          ? { ...s, modifiedContent: formatted }
          : s
      )
    )
  } else if (modifiedEditor && shown === typed) {
    // Text typed while the formatter ran is newer, so only the text it was given is replaced.
    syncContentUpdate(modifiedEditor, diffModelText(formatted, diffSectionHasBom(section)))
  }
  return formatted
}
