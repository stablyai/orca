import { useEffect, useEffectEvent, useRef } from 'react'
import type React from 'react'
import type { VirtualItem } from '@tanstack/react-virtual'
import { useAppStore } from '@/store'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { WorktreeGroupBy } from '../../../../../../shared/sidebar-list/row-types'
import type { RenderRow } from '../listing/render-row'
import { getMountedWorktreeOptionsById } from '../rows/option-dom'

const getAppStoreState = (): ReturnType<typeof useAppStore.getState> => useAppStore.getState()
const EMPTY_VISIBLE_REVIEW_IDS: string[] = []

export function installWorktreeVisibleRefreshVisibilityListener(onChange: () => void): () => void {
  document.addEventListener('visibilitychange', onChange)
  return () => document.removeEventListener('visibilitychange', onChange)
}

export function visibleReviewCardIds(args: {
  renderRows: RenderRow[]
  virtualItems: readonly VirtualItem[]
}): string[] {
  const { renderRows, virtualItems } = args
  const ids: string[] = []
  for (const item of virtualItems) {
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
  const { renderRows, virtualItems, scrollRef } = args
  const { setVisibleReviewCardWorktreeIds: publish } = getAppStoreState()
  const syncCards = useRef<(() => void) | null>(null)
  const readCandidates = useEffectEvent(() => visibleReviewCardIds({ renderRows, virtualItems }))
  const cardProps = useAppStore((s) => s.worktreeCardProperties)
  const enabled =
    args.groupBy === 'pr-status' ||
    (args.newCardStyle && !args.newCardStyleV2
      ? cardProps.includes('status')
      : cardProps.includes('pr') || cardProps.includes('ci'))

  useEffect(() => {
    const scroll = scrollRef.current
    if (!enabled || !scroll) {
      publish(EMPTY_VISIBLE_REVIEW_IDS)
      return
    }

    let candidates = EMPTY_VISIBLE_REVIEW_IDS
    const observed = new Map<Element, { id: string; intersects: boolean | null }>()
    const update = (): void => {
      if (document.visibilityState !== 'visible') {
        return
      }
      const intersectingIds = new Set<string>()
      for (const { id, intersects } of observed.values()) {
        // A new target needs its first entry before the whole range can be reported.
        if (intersects === null) {
          return
        }
        if (intersects) {
          intersectingIds.add(id)
        }
      }
      publish(candidates.filter((id) => intersectingIds.has(id)))
    }
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const card = observed.get(entry.target)
          if (card) {
            card.intersects = entry.intersectionRect.height > 0 && entry.intersectionRatio > 0
          }
        }
        update()
      },
      // Edge contact can have isIntersecting=true with no visible pixels.
      { root: scroll, threshold: Number.EPSILON }
    )
    const sync = (): void => {
      if (document.visibilityState !== 'visible') {
        return
      }
      candidates = readCandidates()
      const mounted = new Set<Element>()
      for (const [id, options] of getMountedWorktreeOptionsById(candidates, scroll)) {
        for (const option of options) {
          const target =
            option.querySelector('[data-worktree-card-surface]')?.firstElementChild ?? option
          mounted.add(target)
          if (!observed.has(target)) {
            observed.set(target, { id, intersects: null })
            observer.observe(target)
          }
        }
      }
      for (const target of observed.keys()) {
        if (!mounted.has(target)) {
          observer.unobserve(target)
          observed.delete(target)
        }
      }
      update()
    }
    syncCards.current = sync
    const reset = (): void => {
      observer.disconnect()
      observer.takeRecords()
      observed.clear()
    }
    const stopVisibility = installWorktreeVisibleRefreshVisibilityListener(() => {
      if (document.visibilityState === 'visible') {
        sync()
      } else {
        reset()
        publish(EMPTY_VISIBLE_REVIEW_IDS)
      }
    })
    if (document.visibilityState !== 'visible') {
      publish(EMPTY_VISIBLE_REVIEW_IDS)
    }
    return () => {
      syncCards.current = null
      stopVisibility()
      reset()
    }
  }, [enabled, scrollRef, publish])

  useEffect(() => {
    syncCards.current?.()
  }, [enabled, renderRows, virtualItems, scrollRef, publish])

  useEffect(() => () => publish(EMPTY_VISIBLE_REVIEW_IDS), [publish])
}
