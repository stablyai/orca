import { useState } from 'react'
import { NATIVE_CHAT_MAX_FILL_PAGES } from '#shared/native-chat/transcript/folding/native-chat-fill-page-limit'
import type { NativeChatTurnRows } from './use-native-chat-turn-membership'

/** `cutTurnKey` while its start is on its way. Its rows show instead once a fill's worth of pages has not
 *  reached that start or loading stopped, and when a turn the reader opened is not loaded: it may be this one. */
export function useNativeChatFoldedCutTurn(
  { cutTurnKey, turnKeys }: Pick<NativeChatTurnRows, 'cutTurnKey' | 'turnKeys'>,
  expandedTurnKeys: ReadonlySet<string>,
  oldestSequence = Number.POSITIVE_INFINITY
): { foldedCutTurnKey: string | undefined; showCutTurn: () => void } {
  const [seen, setSeen] = useState({ key: cutTurnKey, oldest: oldestSequence, pages: 0 })
  if (seen.key !== cutTurnKey || oldestSequence < seen.oldest) {
    setSeen({
      key: cutTurnKey,
      oldest: oldestSequence,
      pages: seen.key === cutTurnKey ? seen.pages + 1 : 0
    })
  }
  const [shownKey, setShownKey] = useState<string>()
  const folds =
    cutTurnKey !== undefined &&
    cutTurnKey !== shownKey &&
    seen.pages < NATIVE_CHAT_MAX_FILL_PAGES &&
    [...expandedTurnKeys].every((key) => turnKeys.includes(key))
  return {
    foldedCutTurnKey: folds ? cutTurnKey : undefined,
    showCutTurn: () => setShownKey(cutTurnKey)
  }
}
