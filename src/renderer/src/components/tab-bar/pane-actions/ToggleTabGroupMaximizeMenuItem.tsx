import { Maximize2, Minimize2 } from 'lucide-react'
import { ContextMenuItem, ContextMenuShortcut } from '@/components/ui/context-menu'
import { DropdownMenuItem, DropdownMenuShortcut } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { useOptionalShortcutLabel } from '@/lib/keyboard/useShortcutLabel'
import { appStoreActions } from '@/store/actions'
import { useAppStoreEntry } from '@/store/use-app-store-keys'
import { useMaximizedGroupId } from '@/store/slices/tabs/use-maximized-group-id'

/** Maximizes the menu's split group over the worktree, or restores the previous split. */
export function ToggleTabGroupMaximizeMenuItem({
  menuKind = 'dropdown',
  worktreeId,
  groupId
}: {
  menuKind?: 'dropdown' | 'context'
  worktreeId: string
  groupId: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const maximizedGroupId = useMaximizedGroupId(worktreeId)
  const layout = useAppStoreEntry('layoutByWorktree', worktreeId)
  const shortcut = useOptionalShortcutLabel('tabGroup.toggleMaximize')
  if (layout?.type !== 'split') {
    return null
  }
  const isMaximized = maximizedGroupId === groupId
  const Item = menuKind === 'context' ? ContextMenuItem : DropdownMenuItem
  const Shortcut = menuKind === 'context' ? ContextMenuShortcut : DropdownMenuShortcut
  const iconClassName = menuKind === 'context' ? 'size-3.5' : 'size-4'
  return (
    <Item onSelect={() => appStoreActions.toggleTabGroupMaximize(worktreeId, groupId)}>
      {isMaximized ? (
        <Minimize2 className={iconClassName} />
      ) : (
        <Maximize2 className={iconClassName} />
      )}
      {isMaximized
        ? t('components.tab.group.restoreSplit', 'Restore split')
        : t('components.tab.group.maximizePane', 'Maximize pane')}
      {shortcut ? <Shortcut>{shortcut}</Shortcut> : null}
    </Item>
  )
}
