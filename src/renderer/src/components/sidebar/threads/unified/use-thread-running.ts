import { useCallback } from 'react'
import { useAppViewExternalStore } from '@/store/retained-views/app-state-view'
import type { AgentStatusProjection } from '@/store/slices/agent-status/projection/agent-status-projection'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'
import { isThreadRunning, placeholderTabId } from './thread-archive-rule'

export function useThreadRunning(
  projection: AgentStatusProjection | null,
  paneKey: string,
  worktreeId?: string
) {
  const subscribe = useCallback(
    (notify: () => void) => {
      if (!projection) {
        return subscribeToNothing()
      }
      // A different child can keep the same true result. Follow the new dependencies even then.
      const stops = new Map<string, () => void>()
      const refresh = () => {
        const visited = new Set<string>()
        const running = isThreadRunning(projection, paneKey, (key) => {
          visited.add(key)
          if (!stops.has(key)) {
            const row = projection.subscribe(`row\0${key}`, changed)
            const children = projection.subscribe(`children\0${key}`, changed)
            stops.set(key, () => {
              row()
              children()
            })
          }
        })
        for (const [key, stop] of stops) {
          if (!visited.has(key)) {
            stop()
            stops.delete(key)
          }
        }
        return running
      }
      let running = refresh()
      function changed() {
        const next = refresh()
        if (next !== running) {
          running = next
          notify()
        }
      }
      // A newly appearing title has no row subscription yet.
      const stopKeys =
        worktreeId && placeholderTabId(paneKey)
          ? projection.subscribe(`keys\0${worktreeId}`, changed)
          : undefined
      return () => {
        stopKeys?.()
        stops.forEach((stop) => stop())
      }
    },
    [projection, paneKey, worktreeId]
  )
  return useAppViewExternalStore(
    subscribe,
    () => !!projection && isThreadRunning(projection, paneKey)
  )
}
