import { useEffect } from 'react'
import { appStoreActions } from '@/store/actions'
import {
  installVisibleReviewCardScrollListener,
  installWorktreeVisibleRefreshVisibilityListener
} from '../../worktree-list/viewport/use-visible-review-refresh'

/** Keeps pull requests of the threads on screen fresh, as the workspace cards do for theirs. */
export function useVisibleThreadReviews(
  scroller: HTMLElement | null,
  snoozedScroller: HTMLElement | null,
  doneScroller: HTMLElement | null,
  rows: unknown
): void {
  useEffect(() => {
    if (!scroller || rows === null) {
      return
    }
    const scrollers = [scroller, snoozedScroller, doneScroller].filter((area) => area !== null)
    const publish = appStoreActions.setVisibleReviewCardWorktreeIds
    const update = (): void => {
      if (document.visibilityState !== 'visible') {
        publish([])
        return
      }
      const ids = new Set<string>()
      for (const area of scrollers) {
        const viewport = area.getBoundingClientRect()
        for (const mark of area.querySelectorAll<HTMLElement>('[data-review-worktree]')) {
          const { top, bottom } = mark.getBoundingClientRect()
          if (mark.dataset.reviewWorktree && top < viewport.bottom && bottom >= viewport.top) {
            ids.add(mark.dataset.reviewWorktree)
          }
        }
      }
      publish([...ids])
    }
    const observer = new ResizeObserver(update)
    scrollers.forEach((area) => observer.observe(area))
    update()
    const stopVisibility = installWorktreeVisibleRefreshVisibilityListener(update)
    const stopScrolls = scrollers.map((area) =>
      installVisibleReviewCardScrollListener(area, update)
    )
    return () => {
      observer.disconnect()
      stopVisibility()
      stopScrolls.forEach((stop) => stop())
    }
  }, [scroller, snoozedScroller, doneScroller, rows])
  const enabled = rows !== null && scroller !== null
  useEffect(() => {
    if (enabled) {
      return () => appStoreActions.setVisibleReviewCardWorktreeIds([])
    }
    return undefined
  }, [enabled])
}
