import { useLayoutEffect, useState } from 'react'
import {
  KEPT_TRANSCRIPTS_PER_TAB,
  useNativeChatViewState
} from '../../pane/ownership/native-chat-view-memory'
import type { NativeChatTranscriptSlotsInput } from './native-chat-transcript-input'

/** Keeps the turn's rows shown from here on, before the browser paints. */
function useNativeChatShownCutTurn(
  key: string | undefined,
  showCutTurn: (key: string) => void
): void {
  useLayoutEffect(() => {
    if (key !== undefined) {
      showCutTurn(key)
    }
  }, [key, showCutTurn])
}

/** Shows a folded cut turn once nothing loads its start. */
export function useNativeChatStoppedCutTurn(
  stopped: boolean,
  { foldedCutTurnKey, showCutTurn }: ReturnType<typeof useNativeChatFoldedCutTurn>
): void {
  useNativeChatShownCutTurn(stopped ? foldedCutTurnKey : undefined, showCutTurn)
}

/** Whether every opened turn is loaded, so `cutTurnKey` cannot be one of them and may stay folded. */
export function nativeChatCutTurnMayFold(
  cutTurnKey: string | undefined,
  turnKeys: readonly (string | undefined)[],
  expandedTurnKeys: ReadonlySet<string>
): boolean {
  return cutTurnKey !== undefined && [...expandedTurnKeys].every((key) => turnKeys.includes(key))
}

/** `cutTurnKey` while one older page may still reach its start. Its rows show instead once that page lands short
 *  of it or loading stopped, and when a turn the reader opened is not loaded: it may be this one. */
export function useNativeChatFoldedCutTurn(
  {
    transcriptKey,
    cutTurnKey,
    turnKeys,
    expandedTurnKeys,
    hasOlder
  }: Pick<NativeChatTranscriptSlotsInput, 'cutTurnKey' | 'turnKeys' | 'expandedTurnKeys'> & {
    transcriptKey: string
    hasOlder: boolean
  },
  oldestSequence = Number.POSITIVE_INFINITY
): { foldedCutTurnKey: string | undefined; showCutTurn: (key: string) => void } {
  // Kept with the tab: folding rows the reader has seen would lose their place on return.
  const [shownKey, showCutTurn] = useNativeChatViewState<string | undefined>(
    `shown-cut-turn:${transcriptKey}`,
    undefined,
    KEPT_TRANSCRIPTS_PER_TAB
  )
  const [seen, setSeen] = useState({ key: cutTurnKey, oldest: oldestSequence })
  if (cutTurnKey !== undefined && seen.key !== cutTurnKey) {
    setSeen({ key: cutTurnKey, oldest: oldestSequence })
  }
  const folds =
    cutTurnKey !== shownKey &&
    (seen.key !== cutTurnKey || oldestSequence >= seen.oldest) &&
    nativeChatCutTurnMayFold(cutTurnKey, turnKeys, expandedTurnKeys)
  // An unreachable host reports no older rows, which draws the turn without naming it.
  const unnamedKey = !hasOlder && oldestSequence === seen.oldest ? seen.key : undefined
  useNativeChatShownCutTurn(folds ? undefined : (cutTurnKey ?? unnamedKey), showCutTurn)
  return { foldedCutTurnKey: folds ? cutTurnKey : undefined, showCutTurn }
}
