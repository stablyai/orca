import { useEffect, useLayoutEffect, useRef } from 'react'
import type React from 'react'
import type { VirtualItem } from '@tanstack/react-virtual'
import { useAppStore } from '@/store'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { WorktreeGroupBy } from '../../../../../../shared/sidebar-list/row-types'
import type { RenderRow } from '../listing/render-row'
import { getMountedWorktreeOptionsById } from '../rows/option-dom'

const getAppStoreState = (): ReturnType<typeof useAppStore.getState> => useAppStore.getState()
const EMPTY_VISIBLE_REVIEW_IDS: string[] = []
const SCROLL_REPORT_IDLE_MS = 120

export function installWorktreeVisibleRefreshVisibilityListener(onChange: () => void): () => void {
  document.addEventListener('visibilitychange', onChange)
  return () => document.removeEventListener('visibilitychange', onChange)
}

export function installVisibleReviewCardScrollListener(
  scroll: Pick<HTMLElement, 'addEventListener' | 'removeEventListener'>,
  update: () => void
): () => void {
  let frame: number | null = null
  const onScroll = (): void => {
    if (frame !== null) {
      return
    }
    frame = requestAnimationFrame(() => {
      frame = null
      update()
    })
  }
  scroll.addEventListener('scroll', onScroll, { passive: true })
  return () => {
    scroll.removeEventListener('scroll', onScroll)
    if (frame !== null) {
      cancelAnimationFrame(frame)
    }
  }
}

export function visibleReviewCardIds(args: {
  renderRows: RenderRow[]
  virtualItems: readonly VirtualItem[]
  viewportTop: number
  viewportHeight: number
}): string[] {
  const { renderRows, virtualItems, viewportTop, viewportHeight } = args
  const bottom = viewportTop + viewportHeight
  const ids: string[] = []
  for (let i = 0; i < virtualItems.length; i += 1) {
    const item = virtualItems[i]
    if (item.start >= bottom || item.end <= viewportTop) {
      continue
    }
    const row = renderRows[item.index]
    if (
      row?.type === 'item' &&
      (row.repo?.kind ?? 'git') === 'git' &&
      !row.worktree.isBare &&
      !row.worktree.isArchived &&
      Boolean(row.worktree.branch)
    ) {
      ids.push(row.worktree.id)
    }
  }
  return ids
}

export function useVisiblePrRefreshReporting(args: {
  currentWorktreeId: string | null
  worktreeMap: Map<string, Worktree>
  groupBy: WorktreeGroupBy
  newCardStyle: boolean
  newCardStyleV2?: boolean
  renderRows: RenderRow[]
  virtualItems: readonly VirtualItem[]
  scrollRef: React.RefObject<HTMLDivElement | null>
}): void {
  const { setVisibleReviewCardWorktreeIds: publish } = getAppStoreState()
  const cardProps = useAppStore((s) => s.worktreeCardProperties)
  const enabled =
    args.groupBy === 'pr-status' ||
    (args.newCardStyle && !args.newCardStyleV2
      ? cardProps.includes('status')
      : cardProps.includes('pr') || cardProps.includes('ci'))

  // Keep virtualItems/renderRows in refs so scrolling does not tear down and re-add DOM listeners.
  const latestRowsRef = useRef({ renderRows: args.renderRows, virtualItems: args.virtualItems })
  useLayoutEffect(() => {
    latestRowsRef.current = { renderRows: args.renderRows, virtualItems: args.virtualItems }
  })
  const updateRef = useRef<(() => void) | null>(null)

  useEffect(() => {
    let idleTimer: ReturnType<typeof setTimeout> | null = null
    const clearIdle = (): void => {
      if (idleTimer !== null) {
        clearTimeout(idleTimer)
        idleTimer = null
      }
    }
    const update = (): void => {
      clearIdle()
      const scroll = args.scrollRef.current
      if (!enabled || !scroll || document.visibilityState !== 'visible') {
        publish(EMPTY_VISIBLE_REVIEW_IDS)
        return
      }
      const { renderRows, virtualItems } = latestRowsRef.current
      const candidates = visibleReviewCardIds({
        renderRows,
        virtualItems,
        viewportTop: scroll.scrollTop,
        viewportHeight: scroll.clientHeight
      })
      if (candidates.length === 0) {
        publish(EMPTY_VISIBLE_REVIEW_IDS)
        return
      }
      const viewport = scroll.getBoundingClientRect()
      const mountedOptions = getMountedWorktreeOptionsById(candidates, scroll)
      publish(
        candidates.filter((id) =>
          mountedOptions.get(id)?.some((option) => {
            const surface = option.querySelector('[data-worktree-card-surface]')
            const bounds = (surface?.firstElementChild ?? option).getBoundingClientRect()
            return bounds.height > 0 && bounds.top < viewport.bottom && bounds.bottom > viewport.top
          })
        )
      )
    }
    const scheduleDebouncedUpdate = (): void => {
      clearIdle()
      idleTimer = setTimeout(() => {
        idleTimer = null
        update()
      }, SCROLL_REPORT_IDLE_MS)
    }
    updateRef.current = update
    update()
    const stopVisibility = installWorktreeVisibleRefreshVisibilityListener(update)
    const scroll = args.scrollRef.current
    const stopScroll = scroll
      ? installVisibleReviewCardScrollListener(scroll, scheduleDebouncedUpdate)
      : () => {}
    return () => {
      updateRef.current = null
      clearIdle()
      stopVisibility()
      stopScroll()
    }
  }, [enabled, args.scrollRef, publish])

  useEffect(() => {
    updateRef.current?.()
  }, [args.renderRows])

  useEffect(() => () => publish(EMPTY_VISIBLE_REVIEW_IDS), [publish])
}
