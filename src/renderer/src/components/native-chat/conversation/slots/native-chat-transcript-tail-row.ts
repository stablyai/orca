import type { NativeChatAwaitingInput } from '../../../../../../shared/native-chat/transcript/turns/native-chat-terminal-turn'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import type { NativeChatDeliveryNotice } from '../../messages/rows/NativeChatMessageRow'

export function transcriptTailRow(
  isWorking: boolean,
  awaitingInput: NativeChatAwaitingInput | null,
  {
    liveTurnKey,
    runningTurnId,
    shownRows,
    deliveryNotices,
    stopping
  }: {
    liveTurnKey: string | undefined
    runningTurnId: string | null | undefined
    shownRows: readonly Pick<NativeChatMessage, 'id'>[]
    deliveryNotices: ReadonlyMap<string, NativeChatDeliveryNotice> | undefined
    stopping: boolean
  }
): 'awaiting-input' | 'activity' | null {
  if (awaitingInput === 'unshown') {
    return 'awaiting-input'
  }
  if (!isWorking || awaitingInput !== null) {
    return null
  }
  if (
    !stopping &&
    liveTurnKey === undefined &&
    runningTurnId === null &&
    deliveryNotices?.size &&
    shownRows.findLast(({ id }) => deliveryNotices.get(id)?.sending === true)
  ) {
    return null
  }
  return 'activity'
}

/** The row under the transcript and, when none draws, the send whose "Sending…" alone holds the
 *  activity line back: Claude's receipt for it draws that line before the echo, outside the slots. */
export function transcriptTail(
  turnWorking: boolean,
  working: boolean,
  awaitingInput: NativeChatAwaitingInput | null,
  input: Parameters<typeof transcriptTailRow>[2]
): { row: 'awaiting-input' | 'activity' | null; heldSendKey?: string } {
  const row = transcriptTailRow(turnWorking, awaitingInput, input)
  return row === null ? { row, heldSendKey: heldSendKey(working, awaitingInput, input) } : { row }
}

function heldSendKey(
  working: boolean,
  awaitingInput: NativeChatAwaitingInput | null,
  {
    liveTurnKey,
    runningTurnId,
    shownRows,
    deliveryNotices,
    stopping
  }: Parameters<typeof transcriptTailRow>[2]
): string | undefined {
  if (!working || awaitingInput !== null || stopping || !deliveryNotices?.size) {
    return undefined
  }
  if (liveTurnKey !== undefined) {
    return deliveryNotices.get(liveTurnKey)?.sending === true ? liveTurnKey : undefined
  }
  return runningTurnId === null
    ? shownRows.findLast(({ id }) => deliveryNotices.get(id)?.sending === true)?.id
    : undefined
}
