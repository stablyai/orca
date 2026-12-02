import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'

const DISCARDED_DRAWING_UNDO_MS = 5000

export function showDiscardedDrawingUndoToast({
  onExpire,
  onUndo
}: {
  onExpire: () => void
  onUndo: () => void
}): string | number {
  return toast(translate('browser.annotatePalette.drawingDiscarded', 'Drawing discarded'), {
    duration: DISCARDED_DRAWING_UNDO_MS,
    onAutoClose: onExpire,
    onDismiss: onExpire,
    action: {
      label: translate('browser.annotatePalette.undo', 'Undo'),
      onClick: onUndo
    }
  })
}
