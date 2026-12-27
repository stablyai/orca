import { useState } from 'react'
import { Undo2 } from 'lucide-react'
import { ContextMenuItem, ContextMenuShortcut } from '@/components/ui/context-menu'
import { useTranslate } from '@/i18n/use-translate'
import { useOptionalShortcutLabel } from '@/lib/keyboard/useShortcutLabel'
import { runtimeEnvironmentIdUnlessTwin } from '@/lib/workspace/ownership/resolve-owner'
import { useAppStore } from '@/store/index'
import { requestReopenClosedTab } from '../../terminal/tab-lifecycle/reopen-closed-workspace-tab'
import { useHasClosedTabToReopen } from '../../terminal/tab-lifecycle/use-has-closed-tab-to-reopen'

export function ReopenClosedTabMenuItem({ worktreeId }: { worktreeId: string }): React.JSX.Element {
  const t = useTranslate()
  const shortcut = useOptionalShortcutLabel('tab.reopenClosed')
  const hasClosedTab = useHasClosedTabToReopen(worktreeId)
  // A paired server keeps its own closed tabs, which this window cannot see.
  const [onServer] = useState(() =>
    Boolean(runtimeEnvironmentIdUnlessTwin(useAppStore.getState(), worktreeId))
  )
  return (
    <ContextMenuItem
      disabled={!hasClosedTab && !onServer}
      onSelect={() => requestReopenClosedTab(worktreeId)}
    >
      <Undo2 className="size-3.5" />
      {t('keybindings.title.tabReopenClosed', 'Reopen closed tab')}
      {shortcut ? <ContextMenuShortcut>{shortcut}</ContextMenuShortcut> : null}
    </ContextMenuItem>
  )
}
