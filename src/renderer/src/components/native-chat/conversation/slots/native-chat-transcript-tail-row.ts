import type { NativeChatAwaitingInput } from '../../../../../../shared/native-chat/transcript/turns/native-chat-terminal-turn'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import type { NativeChatDeliveryNoticeMap } from '../../session/structured/delivery/structured-agent-session-delivery-notices'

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
    deliveryNotices: NativeChatDeliveryNoticeMap | undefined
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
    deliveryNotices.hasSending !== false &&
    shownRows.findLast(({ id }) => deliveryNotices.get(id)?.sending === true)
  ) {
    return null
  }
  return 'activity'
}
