import type { NativeChatAwaitingInput } from '../../../../../../shared/native-chat/transcript/turns/native-chat-terminal-turn'
import type { NativeChatDeliveryNotice } from '../../messages/rows/NativeChatMessageRow'

export function transcriptTailRow(
  isWorking: boolean,
  awaitingInput: NativeChatAwaitingInput | null,
  {
    liveTurnKey,
    runningTurnId,
    deliveryNotices,
    stopping
  }: {
    liveTurnKey: string | undefined
    runningTurnId: string | null | undefined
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
  if (!stopping && liveTurnKey === undefined && runningTurnId === null && deliveryNotices) {
    for (const notice of deliveryNotices.values()) {
      if (notice.sending === true) {
        return null
      }
    }
  }
  return 'activity'
}
