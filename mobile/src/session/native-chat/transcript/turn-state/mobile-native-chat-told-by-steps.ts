// One command, one row: a background task's row says nothing once the step that started it shows.
import {
  isBackgroundTaskBlock,
  isToolCallBlock,
  type NativeChatBlock,
  type NativeChatMessage
} from '../../../../../../src/shared/native-chat/native-chat-types'
import {
  normalizeBackgroundTaskState,
  withoutBackgroundTaskRows
} from '../../../../../../src/shared/native-chat/input/task-lists/native-chat-background-task-row'

/** The durable record settles a failed task as blocked. */
export function backgroundTaskFailed(block: NativeChatBlock): boolean {
  return isBackgroundTaskBlock(block) && normalizeBackgroundTaskState(block.state) === 'blocked'
}

/** A row of background tasks whose starting steps are all drawn says nothing those steps don't: each
 *  step's row carries its task's state. A failed task keeps its row, which shows the error. */
export function mobileNativeChatTasksToldBySteps(
  message: NativeChatMessage,
  stepDrawn: (callId: string) => boolean
): boolean {
  const tasks = message.blocks.filter(isBackgroundTaskBlock)
  return (
    tasks.length > 0 &&
    tasks.every(
      (task) =>
        task.parentToolUseId && stepDrawn(task.parentToolUseId) && !backgroundTaskFailed(task)
    ) &&
    withoutBackgroundTaskRows(message.blocks).every(isBackgroundTaskBlock)
  )
}

/** The task rows whose starting steps all show as their own lines, which a settled turn's steps do
 *  once it is opened: those steps carry each task's state, so the rows draw nothing. */
export function mobileNativeChatRowsToldBySteps(
  rows: readonly NativeChatMessage[],
  turnKeys: readonly (string | undefined)[],
  folded: ReadonlySet<number>,
  listsSteps: (turnKey: string) => boolean
): number[] {
  const stepRows = new Map<string, number>()
  rows.forEach((message, index) => {
    const turnKey = turnKeys[index]
    if (turnKey === undefined || !listsSteps(turnKey) || folded.has(index)) {
      return
    }
    for (const block of message.blocks) {
      if (isToolCallBlock(block) && block.callId) {
        stepRows.set(block.callId, index)
      }
    }
  })
  return rows.flatMap((message, index) =>
    !folded.has(index) && mobileNativeChatTasksToldBySteps(message, (id) => stepRows.has(id))
      ? [index]
      : []
  )
}
