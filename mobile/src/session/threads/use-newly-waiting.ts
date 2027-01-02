import { useEffect, useRef, useState } from 'react'
import { rowNeedsYou, type AgentListRow } from '../../agents/agent-list-rows'
import { HOST_LIST_POLL_MS } from '../../host-screen/catalog/host-list-queries'
import { useRouteShown } from '../../navigation/route-shown'

/** One wait of one thread: a later question of the same thread is another. */
export const waitKey = ({ key, entry }: AgentListRow): string =>
  `${key}@${entry.agent.stateStartedAt}`

// For as long as this page lives, so no session of it brings the same request up twice.
const raised = new Set<string>()

/** The WSL host or server a thread runs on; null for the computer itself. */
type Place = string | null
type Wait = { key: string; place: Place }
const placeOf = ({ entry }: AgentListRow): Place => entry.executionHost?.id ?? null
const NOWHERE: ReadonlySet<Place> = new Set()
const SERVER_CLOCK_SLACK_MS = 60_000

/**
 * The thread that started waiting on the user while this chat was in front, one at a time. What already waited
 * as the chat came to the front is only counted; `quiet` holds a new one until the user is free.
 */
export function useNewlyWaiting({
  threads,
  servers,
  readAt,
  isOpen,
  quiet
}: {
  threads: readonly AgentListRow[]
  /** The WSL hosts and servers whose threads are among them; each is read after the computer's own. */
  servers: ReadonlySet<string>
  readAt: number | null
  /** The thread on screen. */
  isOpen: (row: AgentListRow) => boolean
  quiet: boolean
}): {
  asking: AgentListRow | null
  dismiss: () => void
  /** It was answered here, so it stays the one that may still come back. */
  keep: (key: string) => void
} {
  const shown = useRouteShown()
  const [queue, setQueue] = useState<readonly Wait[]>([])
  const [up, setUp] = useState<Wait | null>(null)
  const [kept, setKept] = useState<string | null>(null)
  const shownAt = useRef(Infinity)
  useEffect(() => {
    shownAt.current = shown ? Date.now() : Infinity
    if (!shown) {
      setQueue([])
      setUp(null)
    }
  }, [shown])
  // The places read since the chat came to the front. What a place's first read finds waiting is only counted.
  const counted = useRef<ReadonlySet<Place>>(NOWHERE)
  const waiting = threads.filter((row) => rowNeedsYou(row))
  useEffect(() => {
    if (!shown) {
      counted.current = NOWHERE
    } else if (readAt !== null && readAt >= shownAt.current - HOST_LIST_POLL_MS) {
      // A read this recent is not made again.
      const fresh = waiting.filter((row) => !raised.has(waitKey(row)))
      fresh.forEach((row) => raised.add(waitKey(row)))
      const began = fresh.filter(
        (row) =>
          counted.current.has(placeOf(row)) &&
          // A server's first rows can be ones kept from before, and the read after them brings what began since.
          (placeOf(row) === null ||
            row.entry.agent.stateStartedAt >= shownAt.current - SERVER_CLOCK_SLACK_MS)
      )
      if (began.length > 0) {
        setQueue((before) => [
          ...before,
          ...began.map((row) => ({ key: waitKey(row), place: placeOf(row) }))
        ])
      }
      counted.current = new Set([...counted.current, null, ...servers])
    }
  }, [readAt, servers, shown, threads])
  const rowOf = (wait: Wait | null): AgentListRow | null =>
    waiting.find((row) => waitKey(row) === wait?.key && !isOpen(row)) ?? null
  // Gone once it was answered elsewhere, its thread opened, or the user began to write: it has been seen. One
  // answered here can still come back, by Undo or a send that fails, and a place out of reach says nothing.
  const inReach = (wait: Wait) => wait.place === null || servers.has(wait.place)
  const isOver = (wait: Wait) => readAt !== null && inReach(wait) && rowOf(wait) === null
  const waitsStill = queue.filter((wait) => !isOver(wait))
  const next = quiet ? undefined : queue.find(inReach)
  if (waitsStill.length < queue.length) {
    setQueue(waitsStill)
  } else if (up !== null && (isOver(up) || (quiet && up.key !== kept))) {
    setUp(null)
  } else if (next && (up === null || !inReach(up))) {
    // One out of reach waits its turn again rather than hold up the rest.
    setUp(next)
    setQueue([...(up ? [up] : []), ...queue.filter((wait) => wait !== next)])
  }
  return { asking: quiet ? null : rowOf(up), dismiss: () => setUp(null), keep: setKept }
}
