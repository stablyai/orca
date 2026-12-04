import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { parseNotebookTooLargeToSaveMessage } from '../../../../../../shared/editor/notebooks/notebook-file-size-limit'

/**
 * Says why the host refused to save a notebook past the read limit; false for any other error.
 * One notice per file at a time, so repeated autosaves do not stack them.
 */
export function notifyIfNotebookTooLargeToSave(error: unknown, fileId: string): boolean {
  const refused = error instanceof Error ? parseNotebookTooLargeToSaveMessage(error.message) : null
  if (!refused) {
    return false
  }
  toast.error(
    translate(
      'auto.components.editor.editor.save.notebookTooLarge',
      "This notebook would be {{size}} MB, over Orca's {{limit}} MB notebook limit, so it wasn't saved. Your edits are kept. Clear some outputs, then save again.",
      { size: refused.sizeMb, limit: refused.limitMb }
    ),
    { id: `notebook-too-large-to-save:${fileId}` }
  )
  return true
}
