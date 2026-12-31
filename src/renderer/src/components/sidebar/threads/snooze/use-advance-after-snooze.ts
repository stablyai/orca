import { useLayoutEffect, useMemo, useRef } from 'react'
import type { SidebarThread } from '../thread-record'
import { useUnifiedThreads, type UnifiedThreadActions } from '../unified/unified-threads-store'

/** Snoozing the thread in front opens the next one in the list, as if it had been dealt with. */
export function useAdvanceAfterSnooze(
  actions: UnifiedThreadActions,
  threads: readonly SidebarThread[],
  frontKey: string | undefined
): UnifiedThreadActions {
  const latest = useRef({ threads, frontKey, actions })
  useLayoutEffect(() => {
    latest.current = { threads, frontKey, actions }
    return () => {
      latest.current = { threads: [], frontKey: undefined, actions }
    }
  })
  return useMemo(
    () => ({
      ...actions,
      snooze: async (thread, until) => {
        const { paneKey } = thread
        const { threads, frontKey } = latest.current
        // Read before the snooze takes the row away.
        const at = frontKey === paneKey ? threads.findIndex((row) => row.paneKey === paneKey) : -1
        const before = useUnifiedThreads.getState().records.get(paneKey)
        const saved = await actions.snooze(thread, until)
        const { records, snoozedPanes } = useUnifiedThreads.getState()
        // A question or new message can cancel the snooze while its save is in flight.
        const superseded = records.get(paneKey) !== before && !snoozedPanes.has(paneKey)
        if (
          saved &&
          !superseded &&
          at !== -1 &&
          latest.current.actions === actions &&
          latest.current.frontKey === paneKey
        ) {
          const current = new Map(latest.current.threads.map((row) => [row.paneKey, row]))
          for (let offset = 1; offset < threads.length; offset++) {
            const next = current.get(threads[(at + offset) % threads.length].paneKey)
            if (next) {
              actions.open(next)
              break
            }
          }
        }
        return saved
      }
    }),
    [actions]
  )
}
