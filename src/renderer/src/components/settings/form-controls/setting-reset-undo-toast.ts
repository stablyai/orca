import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { INLINE_ACTION_CLASS_NAMES } from '@/components/ui/sonner'

function resetUndoToastId(settingId: string): string {
  return `setting-reset-undo:${settingId}`
}

/** A settings row's Reset discards a custom value in one click; this toast is the way back. */
export function showSettingResetUndoToast({
  settingId,
  settingLabel,
  onUndo
}: {
  settingId: string
  settingLabel: string
  onUndo: () => void
}): void {
  toast(
    translate('settings.resetUndo.message', '{{setting}} reset to default', {
      setting: settingLabel
    }),
    {
      id: resetUndoToastId(settingId),
      classNames: INLINE_ACTION_CLASS_NAMES,
      action: { label: translate('settings.resetUndo.undo', 'Undo'), onClick: onUndo }
    }
  )
}

/** Call on any later edit of the setting: undoing the reset then would discard that edit. */
export function dismissSettingResetUndoToast(settingId: string): void {
  const id = resetUndoToastId(settingId)
  if (toast.getToasts().some((active) => active.id === id)) {
    toast.dismiss(id)
  }
}
