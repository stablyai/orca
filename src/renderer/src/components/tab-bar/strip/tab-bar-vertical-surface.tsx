import React, { useLayoutEffect, useRef } from 'react'
import { SortableContext } from '@dnd-kit/sortable'
import type { Translate } from '@/i18n/use-translate'
import ClientHostedBrowserTabRows from '../browser-tabs/ClientHostedBrowserTabRows'
import { renderTabBarItems } from '../model/tab-bar-item-surface'
import { TabBarNewTabMenu } from '../create-menu/TabBarNewTabMenu'
import type { TabBarNewTabMenuContentProps } from '../create-menu/TabBarNewTabMenuContent'
import type { TabBarProps } from '../tab-bar-props'
import type { TabBarCreateMenuShell } from '../create-menu/use-tab-bar-create-menu-shell'
import type { TabBarItemActions } from '../model/use-tab-bar-item-actions'
import type { TabBarItemProjection } from '../model/use-tab-bar-item-projection'
import type { TabBarRuntimeModel } from '../model/use-tab-bar-runtime-model'
import type { RenderedTabStrip } from './rendered-tab-strip'
import { TAB_STRIP_ORIENTATION, TabStripOrientationProvider } from './tab-strip-orientation'
import { isTabStripPointerGestureActive } from './tab-strip-pointer-gesture'
import { findTabStripSlot } from './tab-strip-slot-geometry'
import { TabStripTooltipProvider } from './TabStripTooltipProvider'

function VerticalTabList({
  activeSlotId,
  layoutKey,
  isFocused,
  children
}: {
  activeSlotId: string | null
  layoutKey: string
  isFocused: boolean
  children: React.ReactNode
}): React.JSX.Element {
  const listRef = useRef<HTMLDivElement>(null)
  const previousRef = useRef<{
    activeSlotId: string | null
    layoutKey: string
    isFocused: boolean
  }>(null)
  useLayoutEffect(() => {
    const previous = previousRef.current
    previousRef.current = { activeSlotId, layoutKey, isFocused }
    // Focus alone reveals only on entering the split, so a manual scroll survives leaving it.
    const focusOnly = previous?.activeSlotId === activeSlotId && previous.layoutKey === layoutKey
    if (focusOnly && !(isFocused && !previous.isFocused)) {
      return
    }
    const list = listRef.current
    const slot = list && activeSlotId ? findTabStripSlot(list, activeSlotId) : undefined
    // Hold the list through tab presses so it cannot slide under the pointer.
    if (!list || !slot || isTabStripPointerGestureActive()) {
      return
    }
    const listRect = list.getBoundingClientRect()
    const slotRect = slot.getBoundingClientRect()
    if (slotRect.top < listRect.top) {
      list.scrollTop -= listRect.top - slotRect.top
    } else if (slotRect.bottom > listRect.bottom) {
      list.scrollTop += slotRect.bottom - listRect.bottom
    }
  }, [activeSlotId, layoutKey, isFocused])

  return (
    <div
      ref={listRef}
      // Tab drags clip drop targets to this box (tab-drag-collision.ts), so rows scrolled out of view take no drops.
      data-tab-strip-scroller=""
      className="group/tab-strip scrollbar-sleek flex min-h-0 flex-col gap-tab-strip-gap overflow-y-auto overflow-x-hidden p-tab-strip-inset"
    >
      {children}
    </div>
  )
}

export function renderTabBarVerticalSurface(
  {
    props,
    runtime,
    createMenu,
    itemProjection,
    strip,
    activeClientHostedBrowserRowId,
    itemActions,
    surfaceRef,
    bot,
    sharedBot,
    botGroup
  }: {
    props: TabBarProps
    runtime: TabBarRuntimeModel
    createMenu: TabBarCreateMenuShell
    itemProjection: TabBarItemProjection
    strip: RenderedTabStrip
    activeClientHostedBrowserRowId: string | null
    itemActions: TabBarItemActions
    surfaceRef: (node: HTMLDivElement | null) => void
  } & Pick<TabBarNewTabMenuContentProps, 'bot' | 'sharedBot' | 'botGroup'>,
  t: Translate
): React.JSX.Element {
  const { orderedItems, pinnedCount, clientHostedBrowserRows } = strip
  const renderItems = (start: number, end: number): React.ReactNode[] =>
    renderTabBarItems({
      items: orderedItems,
      props,
      runtime,
      actions: itemActions,
      dropIndicatorByVisibleId: strip.dropIndicatorByVisibleId,
      disambiguatedTerminalTitles: itemProjection.disambiguatedTerminalTitles,
      activeClientHostedBrowserRowId,
      segments: end > start ? [{ kind: 'tabs', start: 0, end: end - start }] : [],
      itemOffset: start
    })

  return (
    <TabStripOrientationProvider value={TAB_STRIP_ORIENTATION.vertical}>
      <div ref={surfaceRef} className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden">
        <VerticalTabList
          activeSlotId={activeClientHostedBrowserRowId ?? itemProjection.activeVisibleTabId}
          layoutKey={itemProjection.tabStripLayoutKey}
          isFocused={props.isFocused ?? false}
        >
          <TabStripTooltipProvider>
            {/* A bot's Home keeps its own context so nothing reorders above it. */}
            {pinnedCount > 0 ? (
              <SortableContext items={strip.pinnedSortableIds}>
                {renderItems(0, pinnedCount)}
              </SortableContext>
            ) : null}
            <SortableContext items={strip.sortableIds}>
              {renderItems(pinnedCount, orderedItems.length)}
            </SortableContext>
            {clientHostedBrowserRows.length > 0 ? (
              <ClientHostedBrowserTabRows
                rows={clientHostedBrowserRows}
                worktreeId={props.worktreeId}
                groupId={runtime.resolvedGroupId}
                groupActiveTabId={props.groupActiveTabId ?? null}
              />
            ) : null}
          </TabStripTooltipProvider>
        </VerticalTabList>
        {/* Why outside the list: "+" follows the last tab but stays reachable once the list scrolls. */}
        <TabBarNewTabMenu
          triggerClassName="mx-tab-strip-inset mb-tab-strip-inset"
          t={t}
          props={props}
          runtime={runtime}
          createMenu={createMenu}
          activeUnifiedTabId={itemProjection.activeUnifiedTabId}
          activeClientHostedBrowserRowId={activeClientHostedBrowserRowId}
          bot={bot}
          sharedBot={sharedBot}
          botGroup={botGroup}
        />
      </div>
    </TabStripOrientationProvider>
  )
}
