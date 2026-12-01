import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { INLINE_ACTION_CLASS_NAMES } from '@/components/ui/sonner'

let resetUndoToastCount = 0

function resetUndoToastPrefix(resetKey: string): string {
  return `reset-undo:${resetKey}:`
}

/**
 * Reset discards a custom value in one click, so every Reset offers Undo in a toast.
 * `resetKey` names one value (e.g. one repo's icon); `label` is only the toast copy.
 */
export function offerResetUndo({
  resetKey,
  label,
  undo
}: {
  resetKey: string
  label: string
  undo: () => void
}): void {
  resetUndoToastCount += 1
  toast(translate('resetWithUndo.message', '{{setting}} reset to default', { setting: label }), {
    // Unique per reset so a second reset of the same value cannot replace the first Undo.
    id: `${resetUndoToastPrefix(resetKey)}${resetUndoToastCount}`,
    classNames: INLINE_ACTION_CLASS_NAMES,
    action: { label: translate('resetWithUndo.undo', 'Undo'), onClick: undo }
  })
}

/** Call from every edit of the value: undoing the reset afterwards would discard that edit. */
export function dismissResetUndo(resetKey: string): void {
  const prefix = resetUndoToastPrefix(resetKey)
  for (const active of toast.getToasts()) {
    if (String(active.id).startsWith(prefix)) {
      toast.dismiss(active.id)
    }
  }
}
