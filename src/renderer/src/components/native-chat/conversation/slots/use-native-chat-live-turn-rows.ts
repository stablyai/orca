import { useMemo } from 'react'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import {
  nativeChatLiveTail,
  type NativeChatLiveTail
} from '../../../../../../shared/native-chat/tools/native-chat-live-step'
import { isNativeChatRowInLiveWorkingTurn } from '../../../../../../shared/native-chat/transcript/turns/native-chat-live-turn-membership'

export const NO_LIVE_TURN_ROWS: readonly NativeChatMessage[] = []

/** The rows while any is in the live turn, and what that turn is doing at its end. Both read the saved
 *  rows, which hold while a reply's words grow, so a streamed frame reads none. */
export function useNativeChatLiveTurnRows(
  structureRows: readonly NativeChatMessage[],
  turnKeys: readonly (string | undefined)[],
  liveTurnKey: string | undefined,
  working: boolean,
  unresolvedRowIds: ReadonlySet<string> | undefined
): { liveTurnRows: readonly NativeChatMessage[]; liveTail: NativeChatLiveTail } {
  return useMemo(() => {
    const inLiveTurn = (index: number): boolean =>
      isNativeChatRowInLiveWorkingTurn(
        turnKeys[index],
        liveTurnKey,
        working,
        unresolvedRowIds?.has(structureRows[index]!.id)
      )
    return {
      liveTurnRows:
        working && structureRows.some((_, index) => inLiveTurn(index))
          ? structureRows
          : NO_LIVE_TURN_ROWS,
      liveTail: working ? nativeChatLiveTail(structureRows, inLiveTurn) : 'quiet'
    }
  }, [structureRows, turnKeys, liveTurnKey, working, unresolvedRowIds])
}
