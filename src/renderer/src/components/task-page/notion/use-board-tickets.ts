import { useCallback, useEffect, useRef, useState } from 'react'
import {
  notionListBoardTickets,
  notionSyncBoardTickets
} from '@/runtime/notion/runtime-notion-client'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { BoardTicket } from '../../../../../packages/quibo/src/tickets/board-tickets'

export type BoardTicketsState = {
  tickets: BoardTicket[]
  syncing: boolean
  error: string | null
  unmapped: boolean
}

export function useBoardTickets(
  target: RuntimeClientTarget
): BoardTicketsState & { sync: () => void } {
  const [state, setState] = useState<BoardTicketsState>({
    tickets: [],
    syncing: true,
    error: null,
    unmapped: false
  })
  // Drops answers that arrive after a newer sync.
  const generation = useRef(0)

  const sync = useCallback(() => {
    const current = ++generation.current
    setState((previous) => ({ ...previous, syncing: true, error: null }))
    void notionSyncBoardTickets(target)
      .catch((error: unknown) => ({
        ok: false as const,
        error: error instanceof Error ? error.message : 'Could not reach Notion.',
        unmapped: false
      }))
      .then((result) => {
        if (current !== generation.current) {
          return
        }
        setState((previous) =>
          result.ok
            ? { tickets: result.tickets, syncing: false, error: null, unmapped: false }
            : {
                ...previous,
                syncing: false,
                error: result.error,
                unmapped: result.unmapped === true
              }
        )
      })
  }, [target])

  useEffect(() => {
    let cancelled = false
    void notionListBoardTickets(target)
      .then((tickets) => {
        if (!cancelled) {
          setState((previous) => (previous.tickets.length ? previous : { ...previous, tickets }))
        }
      })
      .catch(() => undefined)
    sync()
    return () => {
      cancelled = true
      generation.current += 1
    }
  }, [sync, target])

  return { ...state, sync }
}
