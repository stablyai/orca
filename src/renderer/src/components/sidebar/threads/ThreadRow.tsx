import { memo } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { ThreadCard, ThreadDoneButton } from './ThreadCard'
import { ThreadMenu } from './ThreadMenu'
import type { SidebarThread } from './thread-history'

/** Takes only primitives and stable callbacks, so one agent's update redraws one row. */
export const ThreadRow = memo(function ThreadRow({
  thread,
  home,
  selected,
  done,
  hasChatTab,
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
  hasChatTab: boolean
  editable: boolean
  canToggle: boolean
  deleteDisabled: boolean
  open: (thread: SidebarThread) => void
  setDone: (paneKey: string, done: boolean) => Promise<void>
  deleteThread: (thread: SidebarThread) => Promise<void>
  onKeyboardMove: (button: HTMLButtonElement) => void
}) {
  const t = useTranslate()
  const action = done
    ? t('threads.reopen', 'Reopen thread')
    : hasChatTab
      ? t('threads.moveToDoneAndClose', 'Move to Done and close tab')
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
  return editable ? (
    <ThreadMenu
      done={done}
      action={action}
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
