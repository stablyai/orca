import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'

export function showFileNoteReceiptSaveFailedToast(retry: () => void): void {
  toast.error(
    translate(
      'components.fileReviewNotes.receiptSaveFailed',
      'The chat received the notes, but Orca could not save their sent status.'
    ),
    {
      action: {
        label: translate('components.fileReviewNotes.retryReceiptSave', 'Retry save'),
        onClick: retry
      }
    }
  )
}
