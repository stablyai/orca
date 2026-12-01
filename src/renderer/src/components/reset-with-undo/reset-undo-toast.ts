import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { INLINE_ACTION_CLASS_NAMES } from '@/components/ui/sonner'

let resetUndoToastCount = 0

function resetUndoToastPrefix(undoLabel: string): string {
  return `reset-undo:${undoLabel}:`
}

/** Reset discards a custom value in one click, so every Reset offers Undo in a toast. */
export function offerResetUndo(undoLabel: string, undo: () => void): void {
  resetUndoToastCount += 1
  toast(
    translate('resetWithUndo.message', '{{setting}} reset to default', { setting: undoLabel }),
    {
      // Unique per reset so a second reset with the same label cannot replace the first Undo.
      id: `${resetUndoToastPrefix(undoLabel)}${resetUndoToastCount}`,
      classNames: INLINE_ACTION_CLASS_NAMES,
      action: { label: translate('resetWithUndo.undo', 'Undo'), onClick: undo }
    }
  )
}

/** Undoing a reset after the value was edited again would discard that edit. */
export function dismissResetUndo(undoLabel: string): void {
  const prefix = resetUndoToastPrefix(undoLabel)
  for (const active of toast.getToasts()) {
    if (String(active.id).startsWith(prefix)) {
      toast.dismiss(active.id)
    }
  }
}
