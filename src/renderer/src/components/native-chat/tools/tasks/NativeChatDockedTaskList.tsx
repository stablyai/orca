import { useMemo } from 'react'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { nativeChatDockedTaskList } from '../../../../../../shared/native-chat/input/task-lists/native-chat-task-list-state'
import { NativeChatTaskList } from './NativeChatTaskList'

export function NativeChatDockedTaskList({
  messages,
  turnKeys
}: {
  /** Rows as of their last change other than a streaming reply's text, so the list holds while
   *  a reply streams. */
  messages: readonly NativeChatMessage[]
  /** Each row's turn, by index into `messages`. */
  turnKeys: readonly (string | undefined)[]
}): React.JSX.Element | null {
  const list = useMemo(() => nativeChatDockedTaskList(messages, turnKeys), [messages, turnKeys])
  if (!list) {
    return null
  }
  return (
    // Under the worker chip, which sits on the transcript's end, the list keeps the dock's 8px gap.
    <div
      data-native-chat-docked-task-list=""
      className="pointer-events-none relative z-10 shrink-0 px-[max(calc(var(--spacing)*3),var(--native-chat-scrollbar-track-reserve,0px))] pb-2 sm:px-[max(calc(var(--spacing)*4),var(--native-chat-scrollbar-track-reserve,0px))] [:is([data-native-chat-worker-dock],[data-native-chat-worker-chip-slot]):has([data-native-chat-background-tasks])+&]:pt-2"
    >
      <div className="pointer-events-auto mx-auto w-full max-w-(--chat-content-max-width) rounded-md bg-chat-canvas">
        <NativeChatTaskList list={list} presentation="composer" />
      </div>
    </div>
  )
}
