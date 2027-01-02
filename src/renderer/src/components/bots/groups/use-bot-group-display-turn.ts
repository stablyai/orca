import { useCallback, useMemo, useSyncExternalStore } from 'react'
import { readBotGroupDisplayTurn, type BotGroupTurn } from '#shared/bots/groups/bot-group'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'
import type { BotGroupSession } from './BotGroupSessionReader'

/** A turn with its reply's newest words: only the turn being written redraws as they arrive. */
export function useBotGroupDisplayTurn(
  saved: BotGroupTurn,
  session: Pick<BotGroupSession, 'liveRead' | 'readLiveTurns'> | undefined
) {
  const { operationId, workerDispatchIds } = saved
  const readLiveTurns = saved.frozenItems ? undefined : session?.readLiveTurns
  // The reader returns the same stretch until one of its rows changes.
  const stretch = useSyncExternalStore(
    (readLiveTurns && session?.liveRead?.subscribe) ?? subscribeToNothing,
    useCallback(
      () => readLiveTurns?.().stretch(operationId, workerDispatchIds),
      [readLiveTurns, operationId, workerDispatchIds]
    )
  )
  return useMemo(
    () =>
      readBotGroupDisplayTurn(
        saved,
        stretch && Object.assign(() => stretch.items, { stretch: () => stretch })
      ),
    [saved, stretch]
  )
}
