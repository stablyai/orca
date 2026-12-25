import { isNativeChatRowInLiveWorkingTurn } from '../../../../../../shared/native-chat/transcript/turns/native-chat-live-turn-membership'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import type { NativeChatTranscriptSlotsInput } from './native-chat-transcript-input'

const NO_ROWS: readonly NativeChatMessage[] = []

/** The rows to look for reasoning in: all of them once one is in the live working turn. */
export function liveTurnRowsForReasoning(
  structureRows: readonly NativeChatMessage[],
  turnKeys: NativeChatTranscriptSlotsInput['turnKeys'],
  liveTurnKey: string | undefined,
  working: boolean,
  unresolvedRowIds: ReadonlySet<string> | undefined
): readonly NativeChatMessage[] {
  return working &&
    structureRows.some((message, index) =>
      isNativeChatRowInLiveWorkingTurn(
        turnKeys[index],
        liveTurnKey,
        working,
        unresolvedRowIds?.has(message.id)
      )
    )
    ? structureRows
    : NO_ROWS
}
