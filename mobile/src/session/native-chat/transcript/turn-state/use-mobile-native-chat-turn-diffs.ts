import { useMemo } from 'react'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { nativeChatTurnMembership } from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-turn-membership'
import {
  nativeChatTurnDiffs,
  type NativeChatTurnDiff
} from '../../../../../../src/shared/native-chat/tools/native-chat-turn-diffs'

type TurnDiffAggregation = {
  diffsByTurn: ReadonlyMap<string, NativeChatTurnDiff>
  /** Each turn's last row, which its diff draws under. */
  lastRows: ReadonlyMap<string, string>
}

const NO_TURN_DIFFS: TurnDiffAggregation = { diffsByTurn: new Map(), lastRows: new Map() }

/** Turn diffs by the row they draw under; `drawnDiffs` leaves out the running turn's. */
export function useMobileNativeChatTurnDiffs(
  rows: readonly NativeChatMessage[],
  structured: boolean,
  shown: boolean,
  turnKeys: readonly (string | undefined)[],
  partialTurnKey: string | undefined,
  runningTurnKey: string | undefined
): {
  turnDiffs: ReadonlyMap<string, NativeChatTurnDiff>
  drawnDiffs: ReadonlyMap<string, NativeChatTurnDiff>
} {
  const aggregation = useMemo((): TurnDiffAggregation => {
    if (!shown) {
      return NO_TURN_DIFFS
    }
    const keys = structured ? turnKeys : nativeChatTurnMembership(rows, null).turnKeys
    const diffsByTurn = nativeChatTurnDiffs(rows, keys, undefined, partialTurnKey)
    const lastRows = new Map<string, string>()
    rows.forEach((row, index) => {
      const key = keys[index]
      if (key !== undefined) {
        lastRows.set(key, row.id)
      }
    })
    return { diffsByTurn, lastRows }
  }, [shown, structured, partialTurnKey, rows, turnKeys])
  return useMemo(() => {
    const { diffsByTurn, lastRows } = aggregation
    const hideRunning = runningTurnKey !== undefined && diffsByTurn.has(runningTurnKey)
    const turnDiffs = new Map<string, NativeChatTurnDiff>()
    const drawnDiffs = hideRunning ? new Map<string, NativeChatTurnDiff>() : turnDiffs
    for (const [key, rowId] of lastRows) {
      const diff = diffsByTurn.get(key)
      if (diff === undefined) {
        continue
      }
      turnDiffs.set(rowId, diff)
      if (hideRunning && key !== runningTurnKey) {
        drawnDiffs.set(rowId, diff)
      }
    }
    return { turnDiffs, drawnDiffs }
  }, [aggregation, runningTurnKey])
}
