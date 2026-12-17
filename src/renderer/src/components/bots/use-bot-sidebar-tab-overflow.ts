import { useCallback, useEffect, useMemo, useState, type RefObject } from 'react'
import type { BotPreviewSignal } from '../../../../shared/bots/bot-collapsed-preview'
import {
  rollUpBotSidebarTabSignal,
  type BotSidebarTab
} from '../../../../shared/bots/bot-sidebar-tabs'
import type { BotSidebarTabMeta } from './use-bot-sidebar-tab-signals'

/** Tracks horizontal tab strip overflow, hidden-tab status rollup, and vertical-wheel scrolling. */
export function useBotSidebarTabOverflow({
  barRef,
  tabs,
  activeTabId,
  metaByTabId
}: {
  barRef: RefObject<HTMLDivElement | null>
  tabs: readonly BotSidebarTab[]
  activeTabId: string | null
  metaByTabId: ReadonlyMap<string, BotSidebarTabMeta>
}) {
  const [state, setState] = useState<{
    left: boolean
    right: boolean
    hiddenTabIds: string[]
  }>({
    left: false,
    right: false,
    hiddenTabIds: []
  })

  const sync = useCallback((): void => {
    const bar = barRef.current
    if (!bar) {
      return
    }
    const left = bar.scrollLeft > 2
    const right = bar.scrollLeft + bar.clientWidth < bar.scrollWidth - 2
    const barRect = bar.getBoundingClientRect()
    const hiddenTabIds: string[] = []
    if (left || right) {
      const nodes = bar.querySelectorAll<HTMLElement>('[data-bot-sidebar-tab-id]')
      for (const node of nodes) {
        const rect = node.getBoundingClientRect()
        const id = node.getAttribute('data-bot-sidebar-tab-id')
        // Include tabs clipped past either edge so their alert dot rolls up onto the overflow menu.
        if (id && (rect.left < barRect.left - 2 || rect.right > barRect.right + 2)) {
          hiddenTabIds.push(id)
        }
      }
    }
    setState((prev) =>
      prev.left === left &&
      prev.right === right &&
      prev.hiddenTabIds.length === hiddenTabIds.length &&
      prev.hiddenTabIds.every((id, index) => id === hiddenTabIds[index])
        ? prev
        : { left, right, hiddenTabIds }
    )
  }, [barRef])

  // Track width-affecting count/signal changes so overflow and hidden badges remeasure immediately.
  const layoutSignature = useMemo(
    () =>
      tabs
        .map((tab) => {
          const meta = metaByTabId.get(tab.id)
          return `${tab.id}:${tab.name}:${meta?.count ?? 0}:${meta?.signal ?? ''}`
        })
        .join('|'),
    [tabs, metaByTabId]
  )

  useEffect(() => {
    const bar = barRef.current
    if (!bar) {
      return
    }
    sync()
    const observer = new ResizeObserver(sync)
    observer.observe(bar)
    return () => observer.disconnect()
  }, [barRef, layoutSignature, sync])

  // Convert vertical mouse wheel scrolls on the tab strip into horizontal scrolling.
  useEffect(() => {
    const bar = barRef.current
    if (!bar) {
      return
    }
    const onWheel = (event: WheelEvent): void => {
      if (bar.scrollWidth <= bar.clientWidth + 2) {
        return
      }
      if (Math.abs(event.deltaY) <= Math.abs(event.deltaX) || event.deltaY === 0) {
        return
      }
      event.preventDefault()
      bar.scrollLeft += event.deltaY
      sync()
    }
    bar.addEventListener('wheel', onWheel, { passive: false })
    return () => bar.removeEventListener('wheel', onWheel)
  }, [barRef, tabs.length, sync])

  // Keep the selected custom tab scrolled into view when switching from keyboard or overflow menu.
  useEffect(() => {
    const bar = barRef.current
    if (!bar || activeTabId === null) {
      return
    }
    const el = bar.querySelector<HTMLElement>(
      `[data-bot-sidebar-tab-id="${CSS.escape(activeTabId)}"]`
    )
    el?.scrollIntoView({ inline: 'nearest', block: 'nearest' })
    sync()
  }, [barRef, activeTabId, sync])

  const hiddenSignal: BotPreviewSignal = useMemo(
    () =>
      rollUpBotSidebarTabSignal(
        state.hiddenTabIds.map((id) =>
          id === activeTabId ? null : (metaByTabId.get(id)?.signal ?? null)
        )
      ),
    [state.hiddenTabIds, activeTabId, metaByTabId]
  )

  return {
    left: state.left,
    right: state.right,
    hasOverflow: state.left || state.right,
    hiddenSignal,
    sync
  }
}
