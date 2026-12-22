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

/** A failed task (the durable record settles it as blocked) or one whose status was lost keeps its
 *  own row: both have news its step's row doesn't tell. In an active turn, still-running tasks
 *  keep their own row until they settle cleanly (`done` / `idle`). */
function backgroundTaskKeepsRow(block: NativeChatBlock, activeTurn: boolean): boolean {
  if (!isBackgroundTaskBlock(block)) {
    return false
  }
  const state = normalizeBackgroundTaskState(block.state)
  if (state === 'blocked' || state === 'unverifiable') {
    return true
  }
  return activeTurn && state !== 'done' && state !== 'idle'
}

/** A row of background tasks whose starting steps are all drawn says nothing those steps don't: each
 *  step's row carries its task's state. A failed, unavailable, or active-turn running task keeps its row. */
export function mobileNativeChatTasksToldBySteps(
  message: NativeChatMessage,
  stepDrawn: (callId: string) => boolean,
  activeTurn = false
): boolean {
  const tasks = message.blocks.filter(isBackgroundTaskBlock)
  return (
    tasks.length > 0 &&
    tasks.every(
      (task) =>
        task.parentToolUseId &&
        stepDrawn(task.parentToolUseId) &&
        !backgroundTaskKeepsRow(task, activeTurn)
    ) &&
    withoutBackgroundTaskRows(message.blocks).every(isBackgroundTaskBlock)
  )
}

/** The task rows whose starting steps are drawn (in an active turn or an opened settled turn):
 *  those steps carry each settled task's state, so the duplicate task rows draw nothing. */
export function mobileNativeChatRowsToldBySteps(
  rows: readonly NativeChatMessage[],
  turnKeys: readonly (string | undefined)[],
  folded: ReadonlySet<number>,
  listsSteps: (turnKey: string) => boolean,
  isActiveTurn: (turnKey: string) => boolean = () => false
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
  return rows.flatMap((message, index) => {
    const turnKey = turnKeys[index]
    return !folded.has(index) &&
      mobileNativeChatTasksToldBySteps(
        message,
        (id) => stepRows.has(id),
        turnKey !== undefined && isActiveTurn(turnKey)
      )
      ? [index]
      : []
  })
}
