import { useLayoutEffect, useRef } from 'react'
import { BoundedMap } from '#shared/collections/bounded-map'

// Session-only, so each list keeps its place across workspace switches and sidebar-tab unmounts.
const scrollTopByList = new BoundedMap<string, number>({ maxEntries: 512 })

/** Remembers the shared file-list scroller's position per workspace and change scope. */
export function useFileListScrollMemory({
  scroller,
  workspaceKey,
  scopeKey,
  filtering,
  settled
}: {
  /** Null when the panel does not scroll itself. */
  scroller: HTMLElement | null
  workspaceKey: string
  scopeKey: string
  filtering: boolean
  /** False while rows are still loading, so a list that is too short may yet grow. */
  settled: boolean
}): void {
  const listKey = JSON.stringify([workspaceKey, scopeKey])
  const shown = useRef<{ scroller: HTMLElement; workspaceKey: string } | null>(null)
  const pendingScrollTop = useRef<number | null>(null)

  // No deps: a restore that did not fit yet retries as renders add rows.
  useLayoutEffect(() => {
    if (
      scroller &&
      (shown.current?.scroller !== scroller || shown.current.workspaceKey !== workspaceKey)
    ) {
      shown.current = { scroller, workspaceKey }
      pendingScrollTop.current = scrollTopByList.get(listKey) ?? 0
    }
    const target = pendingScrollTop.current
    if (!scroller || target === null) {
      return
    }
    if (filtering) {
      pendingScrollTop.current = null
      return
    }
    if (scroller.scrollTop !== target) {
      scroller.scrollTop = target
      // The browser's own event comes after this commit; virtualized rows must move within it.
      scroller.dispatchEvent(new Event('scroll'))
    }
    if (settled || scroller.scrollTop >= target - 1) {
      pendingScrollTop.current = null
    }
  })

  useLayoutEffect(() => {
    // Filter results have their own positions, and a workspace switch clears the filter.
    if (!scroller || filtering) {
      return
    }
    const remember = (): void => {
      const { scrollTop } = scroller
      if (pendingScrollTop.current !== null) {
        // An unfinished restore rests at the bottom; only the user moves away from there.
        if (scrollTop >= scroller.scrollHeight - scroller.clientHeight - 1) {
          return
        }
        pendingScrollTop.current = null
      }
      scrollTopByList.set(listKey, scrollTop)
    }
    scroller.addEventListener('scroll', remember, { passive: true })
    return () => scroller.removeEventListener('scroll', remember)
  }, [scroller, listKey, filtering])
}
