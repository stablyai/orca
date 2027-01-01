import type { NativeChatResolvedPrompt } from '#shared/native-chat/input/questions/native-chat-resolution-receipt'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import {
  NATIVE_CHAT_EMPTY_TURN_FOLD,
  nativeChatTurnFold,
  nativeChatTurnFoldRow,
  type NativeChatTurnFold,
  type NativeChatTurnFoldRow
} from '#shared/native-chat/transcript/folding/native-chat-turn-fold'
import { mobileNativeChatRowsToldBySteps } from './mobile-native-chat-told-by-steps'
import { mobileNativeChatOutlivesTurn } from './mobile-native-chat-turn-summary'

const NO_EXPANDED_TURNS: ReadonlySet<string> = new Set()

type MobileNativeChatFoldBase = {
  foldRows: readonly NativeChatTurnFoldRow[]
  wouldFoldRows: ReadonlySet<number>
  wouldFoldTurnKeys: ReadonlySet<string>
  wouldKeepFailures: ReadonlySet<number>
  turnsContiguous: boolean
}

export const EMPTY_MOBILE_NATIVE_CHAT_FOLD_BASE: MobileNativeChatFoldBase = {
  foldRows: [],
  wouldFoldRows: new Set(),
  wouldFoldTurnKeys: new Set(),
  wouldKeepFailures: new Set(),
  turnsContiguous: true
}

export type MobileNativeChatTurnFold = NativeChatTurnFold & {
  /** Steps still shown past their turn's end, for a reader who is up in them. */
  keptOpenRows: ReadonlySet<number>
}

export const EMPTY_MOBILE_NATIVE_CHAT_TURN_FOLD: MobileNativeChatTurnFold = {
  ...NATIVE_CHAT_EMPTY_TURN_FOLD,
  keptOpenRows: new Set()
}

function mobileNativeChatFoldRow(
  message: NativeChatMessage,
  turnKey: string | undefined,
  receipts: ReadonlyMap<string, NativeChatResolvedPrompt> | null | undefined,
  botAnswers: boolean
): NativeChatTurnFoldRow {
  const row = nativeChatTurnFoldRow(message, turnKey, receipts?.get(message.id), botAnswers)
  const outlivesTurn = mobileNativeChatOutlivesTurn(message, row.outlivesTurn)
  return outlivesTurn === row.outlivesTurn ? row : { ...row, outlivesTurn }
}

/** Runs the chat fold once for every turn so settled disclosure and turn-line placement share one pass. */
export function mobileNativeChatFoldBase({
  rows,
  turnKeys,
  receipts,
  markerAnswers,
  stoppedTurnKeys,
  botAnswers
}: {
  rows: readonly NativeChatMessage[]
  turnKeys: readonly (string | undefined)[]
  receipts: ReadonlyMap<string, NativeChatResolvedPrompt> | null | undefined
  markerAnswers: ReadonlyMap<number, number> | undefined
  stoppedTurnKeys: ReadonlySet<string>
  botAnswers: boolean
}): MobileNativeChatFoldBase {
  const allTurnKeys = new Set<string>()
  let previousTurnKey: string | undefined
  let turnsContiguous = true
  const foldRows = rows.map((message, index) => {
    const turnKey = turnKeys[index]
    if (turnKey !== undefined && turnKey !== previousTurnKey) {
      if (allTurnKeys.has(turnKey)) {
        turnsContiguous = false
      } else {
        allTurnKeys.add(turnKey)
      }
      previousTurnKey = turnKey
    }
    return mobileNativeChatFoldRow(message, turnKey, receipts, botAnswers)
  })
  const allFold = nativeChatTurnFold({
    rows: foldRows,
    markerAnswers,
    settledTurnKeys: allTurnKeys,
    stoppedTurnKeys,
    expandedTurnKeys: NO_EXPANDED_TURNS
  })
  return {
    foldRows,
    wouldFoldRows: allFold.foldedRows,
    wouldFoldTurnKeys: allFold.foldableTurnKeys,
    wouldKeepFailures: allFold.keptFailures,
    turnsContiguous
  }
}

export function mobileNativeChatTurnFold(
  rows: readonly NativeChatMessage[],
  turnKeys: readonly (string | undefined)[],
  foldBase: MobileNativeChatFoldBase,
  settledTurnKeys: ReadonlySet<string>,
  expandedTurnKeys: ReadonlySet<string>,
  keptOpenTurnKeys: ReadonlySet<string>
): MobileNativeChatTurnFold {
  if (settledTurnKeys.size === 0) {
    return EMPTY_MOBILE_NATIVE_CHAT_TURN_FOLD
  }
  const foldableTurnKeys = new Set<string>()
  for (const turnKey of foldBase.wouldFoldTurnKeys) {
    if (settledTurnKeys.has(turnKey)) {
      foldableTurnKeys.add(turnKey)
    }
  }
  const foldedRows = new Set<number>()
  const keptOpenRows = new Set<number>()
  if (foldableTurnKeys.size > 0) {
    for (const index of foldBase.wouldFoldRows) {
      const turnKey = turnKeys[index]
      if (turnKey !== undefined && settledTurnKeys.has(turnKey) && !expandedTurnKeys.has(turnKey)) {
        const into = keptOpenTurnKeys.has(turnKey) ? keptOpenRows : foldedRows
        into.add(index)
      }
    }
  }
  // One command, one row: a task row goes while the step that started it shows as its own line.
  const openTurnKeys = new Set(
    [...expandedTurnKeys, ...keptOpenTurnKeys].filter((turnKey) => settledTurnKeys.has(turnKey))
  )
  if (openTurnKeys.size > 0) {
    const told = mobileNativeChatRowsToldBySteps(rows, turnKeys, foldedRows, (turnKey) =>
      openTurnKeys.has(turnKey)
    )
    for (const index of told) {
      foldedRows.add(index)
      keptOpenRows.delete(index)
    }
  }
  const keptFailures = new Set(
    [...foldBase.wouldKeepFailures].filter((index) => {
      const turnKey = turnKeys[index]
      return turnKey !== undefined && settledTurnKeys.has(turnKey) && !openTurnKeys.has(turnKey)
    })
  )
  return { foldedRows, foldableTurnKeys, keptFailures, keptOpenRows }
}
