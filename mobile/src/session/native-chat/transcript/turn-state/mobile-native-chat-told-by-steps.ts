// One command, one row: a background task's row says nothing once the step that started it shows.
import {
  isBackgroundTaskBlock,
  isToolCallBlock,
  type NativeChatBackgroundTaskBlock,
  type NativeChatBlock,
  type NativeChatMessage
} from '../../../../../../src/shared/native-chat/native-chat-types'
import {
  normalizeBackgroundTaskState,
  withoutBackgroundTaskRows
} from '../../../../../../src/shared/native-chat/input/task-lists/native-chat-background-task-row'

/** A failed task (the durable record settles it as blocked) or one whose status was lost keeps its
 *  own row: both have news its step's row doesn't tell. */
function backgroundTaskKeepsRow(block: NativeChatBlock): boolean {
  if (!isBackgroundTaskBlock(block)) {
    return false
  }
  const state = normalizeBackgroundTaskState(block.state)
  return state === 'blocked' || state === 'unverifiable'
}

/** A row of background tasks whose starting steps are all drawn says nothing those steps don't: each
 *  step's row carries its task's state. A failed or unavailable task keeps its row. */
export function mobileNativeChatTasksToldBySteps(
  message: NativeChatMessage,
  stepDrawn: (callId: string, task: NativeChatBackgroundTaskBlock) => boolean
): boolean {
  const tasks = message.blocks.filter(isBackgroundTaskBlock)
  return (
    tasks.length > 0 &&
    tasks.every(
      (task) =>
        task.parentToolUseId &&
        stepDrawn(task.parentToolUseId, task) &&
        !backgroundTaskKeepsRow(task)
    ) &&
    withoutBackgroundTaskRows(message.blocks).every(isBackgroundTaskBlock)
  )
}

/** Live runs and open settled turns show task status and output on the originating step. */
export function mobileNativeChatRowsToldBySteps(
  rows: readonly NativeChatMessage[],
  turnKeys: readonly (string | undefined)[],
  folded: ReadonlySet<number>,
  listsSteps: (turnKey: string, index: number) => boolean,
  liveCommands?: readonly number[]
): number[] {
  const stepRows = new Set<string>()
  const launched = liveCommands && new Map<string, NativeChatBackgroundTaskBlock>()
  rows.forEach((message, index) => {
    const turnKey = turnKeys[index]
    const drawn = turnKey !== undefined && !folded.has(index) && listsSteps(turnKey, index)
    if (!drawn && !launched) {
      return
    }
    for (const block of message.blocks) {
      if (drawn && isToolCallBlock(block) && block.callId) {
        stepRows.add(block.callId)
      } else if (launched && isBackgroundTaskBlock(block) && block.parentToolUseId) {
        launched.set(block.parentToolUseId, block)
      }
    }
  })
  if (liveCommands && launched) {
    // The step can tell only its newest task. Keep failures and ongoing work visible.
    return liveCommands.filter((index) =>
      mobileNativeChatTasksToldBySteps(
        rows[index]!,
        (id, task) =>
          task.kind === 'command' &&
          (task.state === 'done' || task.state === 'idle') &&
          launched.get(id) === task &&
          stepRows.has(id)
      )
    )
  }
  return rows.flatMap((message, index) =>
    !folded.has(index) && mobileNativeChatTasksToldBySteps(message, (id) => stepRows.has(id))
      ? [index]
      : []
  )
}
