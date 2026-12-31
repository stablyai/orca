import type { ReactNode } from 'react'
import { Check, MessageSquareQuote, RotateCcw, Trash2 } from 'lucide-react'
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
  onReference,
  onToggle,
  onDelete
}: {
  disabled?: boolean
  children: ReactNode
  done: boolean
  action: string
  onReference?: () => void
  onToggle?: () => void
  onDelete: () => void
}) {
  const t = useTranslate()
  const Icon = done ? RotateCcw : Check
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div>{children}</div>
      </ContextMenuTrigger>
      <ContextMenuContent>
        {onReference && (
          <ContextMenuItem onSelect={onReference}>
            <MessageSquareQuote />
            {t('components.native-chat.conversationReference.reference', 'Reference conversation')}
          </ContextMenuItem>
        )}
        {onToggle && (
          <>
            <ContextMenuItem onSelect={onToggle}>
              <Icon />
              {action}
            </ContextMenuItem>
            <ContextMenuSeparator />
          </>
        )}
        {!onToggle && onReference && <ContextMenuSeparator />}
        <ContextMenuItem disabled={disabled} variant="destructive" onSelect={onDelete}>
          <Trash2 />
          {t('threads.delete', 'Delete thread')}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}
