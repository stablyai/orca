import { Maximize2, Minimize2 } from 'lucide-react'
import { ContextMenuItem, ContextMenuShortcut } from '@/components/ui/context-menu'
import { DropdownMenuItem, DropdownMenuShortcut } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { useOptionalShortcutLabel } from '@/lib/keyboard/useShortcutLabel'
import { useAppStore } from '@/store/index'
import { selectMaximizedGroupId } from '@/store/slices/tabs/tab-group-maximize'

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
  const maximizedGroupId = useAppStore((state) => selectMaximizedGroupId(state, worktreeId))
  const canMaximize = useAppStore((state) => state.layoutByWorktree[worktreeId]?.type === 'split')
  const toggleTabGroupMaximize = useAppStore((state) => state.toggleTabGroupMaximize)
  const shortcut = useOptionalShortcutLabel('tabGroup.toggleMaximize')
  if (!canMaximize) {
    return null
  }
  const isMaximized = maximizedGroupId === groupId
  const Item = menuKind === 'context' ? ContextMenuItem : DropdownMenuItem
  const Shortcut = menuKind === 'context' ? ContextMenuShortcut : DropdownMenuShortcut
  const iconClassName = menuKind === 'context' ? 'size-3.5' : 'size-4'
  return (
    <Item onSelect={() => toggleTabGroupMaximize(worktreeId, groupId)}>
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
