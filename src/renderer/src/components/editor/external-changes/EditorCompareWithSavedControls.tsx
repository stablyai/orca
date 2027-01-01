import { useState } from 'react'
import { FileDiff } from 'lucide-react'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { editorModelDraftHolder } from '../save/queue/editor-save-disk-precondition'
import { ExternalFileChangeCompareDialog } from './ExternalFileChangeCompareDialog'

/** The "…" menu's Compare with Saved item and the dialog it opens: the saved file beside the unsaved text. */
export function useEditorCompareWithSavedControls(activeFile: OpenFile): {
  menuItem: React.ReactNode
  dialog: React.ReactNode
} {
  const t = useTranslate()
  // The unsaved text as it was when the dialog opened; the dialog is modal, so it cannot change underneath.
  const [draft, setDraft] = useState<string | null>(null)
  const isTextTab =
    activeFile.mode === 'edit' &&
    !activeFile.isUntitled &&
    activeFile.externalMutation !== 'deleted' &&
    activeFile.externalMutation !== 'renamed'
  if (!isTextTab) {
    return { menuItem: undefined, dialog: null }
  }
  const openCompare = (): void => {
    const state = useAppStore.getState()
    const live = state.openFiles.find((openFile) => openFile.id === activeFile.id)
    // A sibling view of this file may own its unsaved text.
    const holder = live ? editorModelDraftHolder(state, live) : undefined
    setDraft(holder ? (state.editorDrafts[holder.id] ?? null) : null)
  }
  const menuItem = (
    <DropdownMenuItem disabled={!activeFile.isDirty} onSelect={openCompare}>
      <FileDiff />
      {t('components.editor.compareWithSaved.action', 'Compare with Saved')}
    </DropdownMenuItem>
  )
  const dialog =
    draft === null ? null : (
      <ExternalFileChangeCompareDialog
        file={activeFile}
        currentContent={draft}
        open
        onOpenChange={(open) => {
          if (!open) {
            setDraft(null)
          }
        }}
      />
    )
  return { menuItem, dialog }
}
