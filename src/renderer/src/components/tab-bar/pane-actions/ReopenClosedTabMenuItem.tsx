import { Undo2 } from 'lucide-react'
import { ContextMenuItem, ContextMenuShortcut } from '@/components/ui/context-menu'
import { useTranslate } from '@/i18n/use-translate'
import { useOptionalShortcutLabel } from '@/lib/keyboard/useShortcutLabel'
import { requestReopenClosedTab } from '../../terminal/tab-lifecycle/reopen-closed-workspace-tab'

/** Always enabled: a paired server's own closed tabs are unknown to this window. */
export function ReopenClosedTabMenuItem({ worktreeId }: { worktreeId: string }): React.JSX.Element {
  const t = useTranslate()
  const shortcut = useOptionalShortcutLabel('tab.reopenClosed')
  return (
    <ContextMenuItem onSelect={() => requestReopenClosedTab(worktreeId)}>
      <Undo2 className="size-3.5" />
      {t('keybindings.title.tabReopenClosed', 'Reopen closed tab')}
      {shortcut ? <ContextMenuShortcut>{shortcut}</ContextMenuShortcut> : null}
    </ContextMenuItem>
  )
}
