import { useState } from 'react'
import type { NativeChatTurnRows } from './use-native-chat-turn-membership'

/** `cutTurnKey` while one older page may still reach its start. Its rows show instead once that page lands
 *  short of it or loading stopped (`shownKey`), and when a turn the reader opened is not loaded: it may be this one. */
export function useNativeChatFoldedCutTurn(
  { cutTurnKey, turnKeys }: Pick<NativeChatTurnRows, 'cutTurnKey' | 'turnKeys'>,
  expandedTurnKeys: ReadonlySet<string>,
  shownKey: string | undefined,
  oldestSequence = Number.POSITIVE_INFINITY
): string | undefined {
  const [seen, setSeen] = useState({ key: cutTurnKey, oldest: oldestSequence })
  if (seen.key !== cutTurnKey) {
    setSeen({ key: cutTurnKey, oldest: oldestSequence })
  }
  const folds =
    cutTurnKey !== undefined &&
    cutTurnKey !== shownKey &&
    (seen.key !== cutTurnKey || oldestSequence >= seen.oldest) &&
    [...expandedTurnKeys].every((key) => turnKeys.includes(key))
  return folds ? cutTurnKey : undefined
}
