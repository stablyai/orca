import { useEffect, useRef, useState } from 'react'
import { rowNeedsYou, type AgentListRow } from '../../agents/agent-list-rows'
import { HOST_LIST_POLL_MS } from '../../host-screen/catalog/host-list-queries'
import { useRouteShown } from '../../navigation/route-shown'

/** One wait of one thread: a later question of the same thread is another. */
export const waitKey = ({ key, entry }: AgentListRow): string =>
  `${key}@${entry.agent.stateStartedAt}`

// For as long as this page lives, so no session of it brings the same request up twice.
const raised = new Set<string>()

/**
 * The thread that started waiting on the user while this chat was in front, one at a time. What already waited
 * as the chat came to the front is only counted; `quiet` holds a new one until the user is free.
 */
export function useNewlyWaiting({
  threads,
  readAt,
  openPaneKey,
  quiet
}: {
  threads: readonly AgentListRow[]
  readAt: number | null
  openPaneKey: string | undefined
  quiet: boolean
}): {
  asking: AgentListRow | null
  dismiss: () => void
  /** It was answered here, so it stays the one that may still come back. */
  keep: (key: string) => void
} {
  const shown = useRouteShown()
  const [queue, setQueue] = useState<readonly string[]>([])
  const [up, setUp] = useState<string | null>(null)
  const [kept, setKept] = useState<string | null>(null)
  const shownAt = useRef(Infinity)
  useEffect(() => {
    shownAt.current = shown ? Date.now() : Infinity
    if (!shown) {
      setQueue([])
      setUp(null)
    }
  }, [shown])
  const counted = useRef(false)
  const waiting = threads.filter((row) => rowNeedsYou(row))
  useEffect(() => {
    if (!shown) {
      counted.current = false
    } else if (readAt !== null && readAt >= shownAt.current - HOST_LIST_POLL_MS) {
      // A read this recent is not made again.
      const fresh = waiting.filter((row) => !raised.has(waitKey(row)))
      fresh.forEach((row) => raised.add(waitKey(row)))
      if (counted.current && fresh.length > 0) {
        setQueue((before) => [...before, ...fresh.map(waitKey)])
      }
      counted.current = true
    }
  }, [readAt, shown, threads])
  const rowOf = (key: string | null | undefined): AgentListRow | null =>
    waiting.find((row) => waitKey(row) === key && row.entry.agent.paneKey !== openPaneKey) ?? null
  // Gone once it was answered elsewhere, its thread opened, or the user began to write: it has been seen. One
  // answered here can still come back, by Undo or a send that fails, and a computer out of reach says nothing.
  const isOver = (key: string) => readAt !== null && rowOf(key) === null
  const waitsStill = queue.filter((key) => !isOver(key))
  if (waitsStill.length < queue.length) {
    setQueue(waitsStill)
  } else if (up !== null && (isOver(up) || (quiet && up !== kept))) {
    setUp(null)
  } else if (up === null && !quiet && queue.length > 0) {
    setUp(queue[0] ?? null)
    setQueue(queue.slice(1))
  }
  return { asking: quiet ? null : rowOf(up), dismiss: () => setUp(null), keep: setKept }
}
