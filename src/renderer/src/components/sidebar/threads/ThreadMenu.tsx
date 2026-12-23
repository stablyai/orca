import type { ReactNode } from 'react'
import { Check, RotateCcw, Trash2 } from 'lucide-react'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import { useTranslate } from '@/i18n/use-translate'

export function ThreadMenu({
  disabled,
  children,
  done,
  action,
  onToggle,
  onDelete
}: {
  disabled?: boolean
  children: ReactNode
  done: boolean
  action: string
  onToggle?: () => void
  onDelete?: () => void
}) {
  const t = useTranslate()
  const Icon = done ? RotateCcw : Check
  if (!onToggle && !onDelete) {
    return children
  }
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div>{children}</div>
      </ContextMenuTrigger>
      <ContextMenuContent>
        {onToggle && (
          <ContextMenuItem onSelect={onToggle}>
            <Icon />
            {action}
          </ContextMenuItem>
        )}
        {onToggle && onDelete && <ContextMenuSeparator />}
        {onDelete && (
          <ContextMenuItem disabled={disabled} variant="destructive" onSelect={onDelete}>
            <Trash2 />
            {t('threads.delete', 'Delete thread')}
          </ContextMenuItem>
        )}
      </ContextMenuContent>
    </ContextMenu>
  )
}
