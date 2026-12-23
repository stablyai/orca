import { Button } from '@/components/ui/button'
import { DialogFooter } from '@/components/ui/dialog'
import { ShortcutKeyCombo } from '@/components/ui/ShortcutKeyCombo'
import { getScreenSubmitModifierLabel } from '@/lib/keyboard/screen-submit-shortcut'
import { useTranslate } from '@/i18n/use-translate'

type TerminalQuickCommandDialogFooterProps = {
  canSave: boolean
  saving: boolean
  onCancel: () => void
  onSave: () => void
}

export function TerminalQuickCommandDialogFooter({
  canSave,
  saving,
  onCancel,
  onSave
}: TerminalQuickCommandDialogFooterProps): React.JSX.Element {
  const t = useTranslate()
  return (
    <DialogFooter variant="bar">
      <Button type="button" variant="ghost" disabled={saving} onClick={onCancel}>
        {t(
          'auto.components.terminal.quick.commands.TerminalQuickCommandDialogFooter.28370f16b9',
          'Cancel'
        )}
      </Button>
      <Button type="button" onClick={onSave} disabled={!canSave}>
        {t(
          'auto.components.terminal.quick.commands.TerminalQuickCommandDialogFooter.2e2b958dfc',
          'Save'
        )}
        <ShortcutKeyCombo size="compact" onFill keys={[getScreenSubmitModifierLabel(), 'Enter']} />
      </Button>
    </DialogFooter>
  )
}
