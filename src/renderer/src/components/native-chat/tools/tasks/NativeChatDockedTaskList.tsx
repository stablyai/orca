import { cn } from '@/lib/class-names'
import { useMemo } from 'react'
import { createPortal } from 'react-dom'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { nativeChatDockedTaskListSnapshot } from '../../../../../../shared/native-chat/input/task-lists/native-chat-task-list-state'
import { useNativeChatComposerTasksSlot } from '../../composer/tray/NativeChatComposerTrayStack'
import { useNativeChatViewState } from '../../pane/ownership/native-chat-view-memory'
import { NativeChatTaskList } from './NativeChatTaskList'

export function NativeChatDockedTaskList({
  messages,
  turnKeys,
  inline = false,
  scopeKey
}: {
  /** Rows as of their last change other than a streaming reply's text, so the list holds while
   *  a reply streams. */
  messages: readonly NativeChatMessage[]
  /** Each row's turn, by index into `messages`. */
  turnKeys: readonly (string | undefined)[]
  /** Keep inline (subagent sheets, standalone fixtures) rather than portaling into the tray stack. */
  inline?: boolean
  /** The transcript this dock belongs to, so a dismissed snapshot stays dismissed across remounts. */
  scopeKey?: string
}): React.JSX.Element | null {
  const snapshot = useMemo(
    () => nativeChatDockedTaskListSnapshot(messages, turnKeys),
    [messages, turnKeys]
  )
  const [dismissedId, setDismissedId] = useNativeChatViewState<string | null>(
    scopeKey ? `task-list-dismissed:${scopeKey}` : undefined,
    null
  )
  const traySlot = useNativeChatComposerTasksSlot()
  if (!snapshot || snapshot.id === dismissedId) {
    return null
  }
  const { list, id } = snapshot
  const dismiss = () => setDismissedId(id)
  if (!inline && traySlot.hosted) {
    return traySlot.slot
      ? createPortal(
          <NativeChatTaskList list={list} presentation="composer" onDismiss={dismiss} />,
          traySlot.slot
        )
      : null
  }
  return (
    // In a subagent's view the open list shares a short pane with the transcript, so it scrolls.
    <div className={cn('shrink-0 px-3 pb-2 sm:px-4', inline && 'flex max-h-1/3 flex-col')}>
      <div
        className={cn(
          'mx-auto w-full max-w-(--chat-content-max-width) rounded-lg border border-border bg-muted/30',
          inline ? 'scrollbar-sleek min-h-0 overflow-y-auto' : 'overflow-hidden'
        )}
      >
        <NativeChatTaskList list={list} presentation="composer" onDismiss={dismiss} />
      </div>
    </div>
  )
}
