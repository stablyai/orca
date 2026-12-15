import { useMemo } from 'react'
import { createPortal } from 'react-dom'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { nativeChatDockedTaskList } from '../../../../../../shared/native-chat/input/task-lists/native-chat-task-list-state'
import { useNativeChatComposerTasksSlot } from '../../composer/tray/NativeChatComposerTrayStack'
import { NativeChatTaskList } from './NativeChatTaskList'

export function NativeChatDockedTaskList({
  messages,
  turnKeys,
  inline = false
}: {
  /** Rows as of their last change other than a streaming reply's text, so the list holds while
   *  a reply streams. */
  messages: readonly NativeChatMessage[]
  /** Each row's turn, by index into `messages`. */
  turnKeys: readonly (string | undefined)[]
  /** Keep inline (subagent sheets, standalone fixtures) rather than portaling into the tray stack. */
  inline?: boolean
}): React.JSX.Element | null {
  const list = useMemo(() => nativeChatDockedTaskList(messages, turnKeys), [messages, turnKeys])
  const traySlot = useNativeChatComposerTasksSlot()
  if (!list) {
    return null
  }
  if (!inline && traySlot.hosted) {
    return traySlot.slot
      ? createPortal(<NativeChatTaskList list={list} presentation="composer" />, traySlot.slot)
      : null
  }
  return (
    <div className="pointer-events-none relative z-10 shrink-0 px-[max(calc(var(--spacing)*3),var(--native-chat-scrollbar-track-reserve,0px))] pb-2 sm:px-[max(calc(var(--spacing)*4),var(--native-chat-scrollbar-track-reserve,0px))]">
      <div className="pointer-events-auto mx-auto w-full max-w-(--chat-content-max-width) overflow-hidden rounded-lg border border-border bg-chat-canvas bg-[linear-gradient(color-mix(in_srgb,var(--muted)_30%,transparent),color-mix(in_srgb,var(--muted)_30%,transparent))]">
        <NativeChatTaskList list={list} presentation="composer" />
      </div>
    </div>
  )
}
