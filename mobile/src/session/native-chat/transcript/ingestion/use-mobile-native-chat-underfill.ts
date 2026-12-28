import { useCallback, useState } from 'react'
import { NATIVE_CHAT_MAX_FILL_PAGES } from '../../../../../../src/shared/native-chat/transcript/folding/native-chat-fill-page-limit'

type FillBudget = {
  scopeKey: string
  turnKey: string
  pages: number
  oldestItemId: string | undefined
}

/** Caps the pages a short list loads by itself while a folded turn swallows them. */
export function useMobileNativeChatUnderfill({
  scopeKey,
  foldedPartialTurnKey: turnKey,
  oldestItemId,
  loadEarlier
}: {
  scopeKey: string
  foldedPartialTurnKey: string | undefined
  oldestItemId: string | undefined
  loadEarlier: ((maxPages?: number) => void) | undefined
}): { fill: () => void; stopped: boolean } {
  const [budget, setBudget] = useState<FillBudget | null>(null)
  const spent = budget?.scopeKey === scopeKey && budget.turnKey === turnKey ? budget : null
  const stopped =
    spent !== null &&
    spent.pages >= NATIVE_CHAT_MAX_FILL_PAGES &&
    spent.oldestItemId !== oldestItemId

  const fill = useCallback(() => {
    if (stopped || !loadEarlier) {
      return
    }
    if (turnKey !== undefined) {
      // Layout and resize can both ask before the first request's loading state commits.
      setBudget((current) => {
        const same = current?.scopeKey === scopeKey && current.turnKey === turnKey ? current : null
        return same && same.oldestItemId === oldestItemId
          ? same
          : { scopeKey, turnKey, pages: (same?.pages ?? 0) + 1, oldestItemId }
      })
    }
    // One page per ask, so pages that draw nothing count against the cap too.
    loadEarlier(turnKey === undefined ? undefined : 1)
  }, [loadEarlier, oldestItemId, scopeKey, stopped, turnKey])

  return { fill, stopped }
}
