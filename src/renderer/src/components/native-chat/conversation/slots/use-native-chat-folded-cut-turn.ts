import { useState } from 'react'
import type { NativeChatTurnRows } from './use-native-chat-turn-membership'

/** `cutTurnKey` while one older page may still reach its start. Its rows show instead once that page lands
 *  short of it or loading stopped, and when a turn the reader opened is not loaded: it may be this one. */
export function useNativeChatFoldedCutTurn(
  { cutTurnKey, turnKeys }: Pick<NativeChatTurnRows, 'cutTurnKey' | 'turnKeys'>,
  expandedTurnKeys: ReadonlySet<string>,
  oldestSequence = Number.POSITIVE_INFINITY
): { foldedCutTurnKey: string | undefined; showCutTurn: () => void } {
  const [seen, setSeen] = useState({ key: cutTurnKey, oldest: oldestSequence })
  if (seen.key !== cutTurnKey) {
    setSeen({ key: cutTurnKey, oldest: oldestSequence })
  }
  const [shownKey, setShownKey] = useState<string>()
  const folds =
    cutTurnKey !== undefined &&
    cutTurnKey !== shownKey &&
    (seen.key !== cutTurnKey || oldestSequence >= seen.oldest) &&
    [...expandedTurnKeys].every((key) => turnKeys.includes(key))
  return {
    foldedCutTurnKey: folds ? cutTurnKey : undefined,
    showCutTurn: () => setShownKey(cutTurnKey)
  }
}
