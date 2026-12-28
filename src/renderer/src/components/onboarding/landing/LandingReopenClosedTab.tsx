import { Undo2 } from 'lucide-react'
import { requestReopenClosedTab } from '@/components/terminal/tab-lifecycle/reopen-closed-workspace-tab'
import { useCanReopenLastClosedTab } from '@/components/terminal/tab-lifecycle/use-can-reopen-closed-tab'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { useOptionalShortcutLabel } from '@/lib/keyboard/useShortcutLabel'

export function LandingReopenClosedTab(): React.JSX.Element | null {
  const t = useTranslate()
  const shortcut = useOptionalShortcutLabel('tab.reopenClosed')
  if (!useCanReopenLastClosedTab()) {
    return null
  }
  return (
    <div className="mt-4 flex justify-center">
      <Button
        type="button"
        variant="ghost-muted"
        size="sm"
        onClick={() => requestReopenClosedTab(null)}
      >
        <Undo2 className="size-3.5" />
        {t('keybindings.title.tabReopenClosed', 'Reopen closed tab')}
        {shortcut ? <span className="text-xs">{shortcut}</span> : null}
      </Button>
    </div>
  )
}
