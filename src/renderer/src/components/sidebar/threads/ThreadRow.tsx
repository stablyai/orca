import { memo } from 'react'
import { toast } from 'sonner'
import { referenceConversationInFocusedChat } from '@/components/native-chat/conversation-reference-insertion'
import { useTranslate } from '@/i18n/use-translate'
import {
  canReferenceSidebarThread,
  sidebarThreadConversationReference
} from '@/lib/sidebar-thread-conversation-reference'
import { ThreadCard, ThreadDoneButton } from './ThreadCard'
import { ThreadMenu } from './ThreadMenu'
import type { SidebarThread, useThreadHistory } from './thread-history'

/** Takes only primitives and stable callbacks, so one agent's update redraws one row. */
export const ThreadRow = memo(function ThreadRow({
  thread,
  home,
  selected,
  done,
  editable,
  canToggle,
  deleteDisabled,
  open,
  setDone,
  deleteThread,
  onKeyboardMove
}: {
  thread: SidebarThread
  home: boolean
  selected: boolean
  done: boolean
  editable: boolean
  canToggle: boolean
  deleteDisabled: boolean
  open: (thread: SidebarThread) => void
  setDone: ReturnType<typeof useThreadHistory>['setDone']
  deleteThread: (thread: SidebarThread) => Promise<void>
  onKeyboardMove: (button: HTMLButtonElement) => void
}) {
  const t = useTranslate()
  const action = done
    ? t('threads.reopen', 'Reopen thread')
    : t('threads.moveToDone', 'Move to Done')
  const toggleDone = async () => {
    try {
      await setDone(thread.paneKey, !done)
    } catch {
      toast.error(t('threads.doneError', 'Could not save the thread status.'))
    }
  }
  const card = (
    <ThreadCard
      thread={thread}
      home={home}
      selected={selected}
      open={open}
      action={
        canToggle ? (
          <ThreadDoneButton
            done={done}
            label={action}
            title={thread.paneTitle.trim()}
            onClick={(event) => {
              if (event.detail === 0 && document.activeElement === event.currentTarget) {
                onKeyboardMove(event.currentTarget)
              }
              void toggleDone()
            }}
          />
        ) : null
      }
    />
  )
  const referenceable = canReferenceSidebarThread(thread)
  return editable ? (
    <ThreadMenu
      done={done}
      action={action}
      onReference={
        referenceable
          ? () =>
              void referenceConversationInFocusedChat(
                sidebarThreadConversationReference(thread, thread.paneTitle.trim() || undefined)
              )
          : undefined
      }
      onToggle={canToggle ? toggleDone : undefined}
      disabled={deleteDisabled}
      onDelete={() => void deleteThread(thread)}
    >
      {card}
    </ThreadMenu>
  ) : (
    card
  )
})
