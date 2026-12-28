// A closed or Done chat row's right-click menu: Open, Done, Remove from list, then Delete chat.
import type React from 'react'
import { CircleCheck, ListX, RotateCcw, SquareArrowOutUpRight, Trash2 } from 'lucide-react'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import { MenuItemBlockedReason } from '@/components/ui/menu-item-blocked-reason'
import { useTranslate } from '@/i18n/use-translate'
import {
  useDeleteOrcaChat,
  useOrcaChatDeleteHostReason
} from '@/lib/agent-session/chat-deletion/orca-chat-delete'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'

type ClosedChatMenuProps = {
  executionHostId: ExecutionHostId
  sessionId: string
  done: boolean
  doneLabel: string
  /** Undefined where the host keeps no Done marks. */
  onToggleDone: (() => void) | undefined
  onOpen: () => void
  onRemove: () => void
}

const stop = (event: React.SyntheticEvent): void => event.stopPropagation()

/** Mounted only while the menu is open, so rows subscribe to nothing for it. */
function ClosedChatMenuItems({
  executionHostId,
  sessionId,
  done,
  doneLabel,
  onToggleDone,
  onOpen,
  onRemove
}: ClosedChatMenuProps): React.JSX.Element {
  const t = useTranslate()
  const deleteChat = useDeleteOrcaChat()
  const reason = useOrcaChatDeleteHostReason(executionHostId)
  const deleteLabel = t('components.sidebar.closedChats.delete', 'Delete chat')
  return (
    <>
      <ContextMenuItem onSelect={onOpen}>
        <SquareArrowOutUpRight className="size-3.5" />
        {t('components.sidebar.closedChats.open', 'Open')}
      </ContextMenuItem>
      {onToggleDone ? (
        <ContextMenuItem onSelect={onToggleDone}>
          {done ? <RotateCcw className="size-3.5" /> : <CircleCheck className="size-3.5" />}
          {doneLabel}
        </ContextMenuItem>
      ) : null}
      <ContextMenuItem onSelect={onRemove}>
        <ListX className="size-3.5" />
        {t('components.sidebar.closedChats.remove', 'Remove from list')}
      </ContextMenuItem>
      <ContextMenuSeparator />
      <MenuItemBlockedReason
        reason={reason}
        label={deleteLabel}
        side="right"
        render={(blocked) => (
          <ContextMenuItem
            variant="destructive"
            {...blocked}
            onSelect={
              reason ? undefined : () => void deleteChat({ hostId: executionHostId, sessionId })
            }
          >
            <Trash2 className="size-3.5" />
            {deleteLabel}
          </ContextMenuItem>
        )}
      />
    </>
  )
}

export function ClosedChatMenu({
  children,
  ...items
}: ClosedChatMenuProps & { children: React.ReactElement }): React.JSX.Element {
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      {/* React bubbles portal events to the card, which would act on a menu pick. */}
      <ContextMenuContent className="w-44" onClick={stop} onKeyDown={stop}>
        <ClosedChatMenuItems {...items} />
      </ContextMenuContent>
    </ContextMenu>
  )
}
