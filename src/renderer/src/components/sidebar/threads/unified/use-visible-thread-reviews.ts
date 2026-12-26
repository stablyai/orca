import { useEffect } from 'react'
import { appStoreActions } from '@/store/actions'
import {
  installVisibleReviewCardScrollListener,
  installWorktreeVisibleRefreshVisibilityListener
} from '../../worktree-list/viewport/use-visible-review-refresh'

/** Keeps pull requests of the threads on screen fresh, as the workspace cards do for theirs. */
export function useVisibleThreadReviews(scroller: HTMLElement | null, rows: unknown): void {
  useEffect(() => {
    if (!scroller) {
      return
    }
    const publish = appStoreActions.setVisibleReviewCardWorktreeIds
    const update = (): void => {
      if (document.visibilityState !== 'visible') {
        publish([])
        return
      }
      const viewport = scroller.getBoundingClientRect()
      const ids = new Set<string>()
      for (const mark of scroller.querySelectorAll<HTMLElement>('[data-review-worktree]')) {
        const { top, bottom } = mark.getBoundingClientRect()
        if (mark.dataset.reviewWorktree && top < viewport.bottom && bottom >= viewport.top) {
          ids.add(mark.dataset.reviewWorktree)
        }
      }
      publish([...ids])
    }
    update()
    const stopVisibility = installWorktreeVisibleRefreshVisibilityListener(update)
    const stopScroll = installVisibleReviewCardScrollListener(scroller, update)
    return () => {
      stopVisibility()
      stopScroll()
    }
  }, [scroller, rows])
  useEffect(() => () => appStoreActions.setVisibleReviewCardWorktreeIds([]), [])
}
