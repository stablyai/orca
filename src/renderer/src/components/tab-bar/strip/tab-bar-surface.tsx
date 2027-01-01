import React from 'react'
import { ChevronLeft, ChevronRight, Plus } from 'lucide-react'
import { resolveWorktreeDisplayName } from '@/lib/workspace/display/worktree-default-display-name'
import { useWorktreeById } from '@/store/workspaces/selection/use-selected-worktree'
import { useLatchedOpen } from '@/hooks/use-latched-open'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { getDropIndicatorClasses } from './drop-indicator'
import { TabStripScrollIndicator } from './TabStripScrollIndicator'
import type { useTabStripOverflowNavigation } from './tab-strip-overflow-navigation'
import type { useTabStripDragScrollHandlers } from './tab-strip-drag-scroll'
import type { TabBarProps } from '../tab-bar-props'
import type { TabBarRuntimeModel } from '../model/use-tab-bar-runtime-model'
import type { TabBarCreateMenuShell } from '../create-menu/use-tab-bar-create-menu-shell'
import type { TabBarItemProjection } from '../model/use-tab-bar-item-projection'
import type { TabBarItemActions } from '../model/use-tab-bar-item-actions'
import { renderTabBarItems } from '../model/tab-bar-item-surface'
import { WindowedTabStrip } from './WindowedTabStrip'
import type { TabStripSegment } from './tab-strip-window'
import ClientHostedBrowserTabRows from '../browser-tabs/ClientHostedBrowserTabRows'
import type { ChatTabBotLookup } from '@/lib/workspace/tabs/order/bot-home-tab-order'
import type { Bot } from '#shared/bot-types'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import type { TabBarNewTabMenuContentProps } from '../create-menu/TabBarNewTabMenuContent'
import {
  LazyTabBarNewTabMenuContent,
  warmTabBarNewTabMenu
} from '../create-menu/tab-bar-new-tab-menu-preload'
import { PinnedHomeTabSlot } from './PinnedHomeTabSlot'
import {
  newTabButtonHideClassName,
  type RenderedTabStrip,
  stripSizeClassName
} from './rendered-tab-strip'

function TabStripWorkspaceLabel({ worktreeId }: { worktreeId: string }): React.JSX.Element | null {
  const worktree = useWorktreeById(worktreeId)
  const name = worktree && resolveWorktreeDisplayName(worktree)
  return name ? (
    <span
      title={name}
      className="titlebar-no-drag mx-2 max-w-[min(9rem,22%)] shrink-0 self-center truncate text-xs font-medium text-muted-foreground @max-[200px]/tab-strip:hidden"
    >
      {name}
    </span>
  ) : null
}

function TabBarNewTabMenuContentHost(
  menuProps: TabBarNewTabMenuContentProps
): React.JSX.Element | null {
  const hasOpened = useLatchedOpen(menuProps.createMenu.newTabMenuOpen)
  if (!hasOpened) {
    return null
  }
  return (
    <React.Suspense fallback={null}>
      <LazyTabBarNewTabMenuContent {...menuProps} />
    </React.Suspense>
  )
}

export function renderTabBarSurface(
  {
    props,
    runtime,
    createMenu,
    itemProjection,
    strip,
    tabStripNavigation,
    tabStripDragScroll,
    activeClientHostedBrowserRowId,
    itemActions,
    homeBotFor,
    legacyOwner,
    surfaceRef,
    bot,
    sharedBot,
    botGroup
  }: {
    props: TabBarProps
    runtime: TabBarRuntimeModel
    createMenu: TabBarCreateMenuShell
    itemProjection: TabBarItemProjection
    /** What renders: a pinned bot Home in its own slot, then the scrolling strip's tabs. */
    strip: RenderedTabStrip
    tabStripNavigation: ReturnType<typeof useTabStripOverflowNavigation>
    tabStripDragScroll: ReturnType<typeof useTabStripDragScrollHandlers>
    activeClientHostedBrowserRowId: string | null
    itemActions: TabBarItemActions
    homeBotFor: ChatTabBotLookup | null
    legacyOwner: string | null
    surfaceRef: (node: HTMLDivElement | null) => void
    /** Set in a bot's home, where the menu leads with a new chat with the bot. */
    bot: Bot | null
    /** Set for an agent shared with this account, whose home here holds only its chats: the agents
     *  its owner offers, null until read. */
    sharedBot: TabBarNewTabMenuContentProps['sharedBot']
    /** Set in a group's home, where the menu leads with a new thread. */
    botGroup: BotGroup | null
  },
  t: Translate = translate
): React.JSX.Element {
  const { worktreeId } = props
  const { resolvedGroupId } = runtime
  const { newTabMenuOpen, setNewTabMenuOpen } = createMenu
  const { activeVisibleTabId } = itemProjection
  const {
    orderedItems,
    sortableIds,
    dropIndicatorByVisibleId,
    clientHostedBrowserRows,
    pinnedCount
  } = strip
  const { tabStripRef, tabStripOverflowState, scrollTabStrip, subscribeToStripResize } =
    tabStripNavigation
  const renderItems = (
    segments: readonly TabStripSegment[],
    itemOffset = pinnedCount
  ): React.ReactNode[] =>
    renderTabBarItems({
      items: orderedItems,
      homeBotFor,
      legacyOwner,
      props,
      runtime,
      actions: itemActions,
      dropIndicatorByVisibleId,
      disambiguatedTerminalTitles: itemProjection.disambiguatedTerminalTitles,
      activeClientHostedBrowserRowId,
      segments,
      itemOffset
    })

  return (
    // Use the space left after window chips and actions for the label, chevrons and new-tab button.
    <div
      ref={surfaceRef}
      className="@container/tab-strip flex items-stretch h-full overflow-hidden flex-1 min-w-0"
    >
      {!bot && !botGroup && !pinnedCount && strip.stripHasTabs ? (
        <TabStripWorkspaceLabel worktreeId={worktreeId} />
      ) : null}
      {pinnedCount > 0 ? (
        <PinnedHomeTabSlot sortableIds={strip.pinnedSortableIds} withStrip={strip.stripHasTabs}>
          {renderItems([{ kind: 'tabs', start: 0, end: pinnedCount }], 0)}
        </PinnedHomeTabSlot>
      ) : null}
      {tabStripOverflowState.hasOverflow ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-xs"
              className="mx-0.5 my-auto h-pill w-5 @max-[260px]/tab-strip:hidden"
              style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
              aria-label={t('auto.components.tab.bar.TabBar.7a9b4af2af', 'Scroll tabs left')}
              aria-disabled={!tabStripOverflowState.canScrollStart}
              disabled={
                !tabStripDragScroll.isTabDragActive && !tabStripOverflowState.canScrollStart
              }
              onClick={() => scrollTabStrip('start')}
              onPointerEnter={tabStripDragScroll.onDragScrollStartEnter}
              onPointerLeave={tabStripDragScroll.onDragScrollLeave}
            >
              <ChevronLeft className="size-3.5" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={6}>
            {t('auto.components.tab.bar.TabBar.7a9b4af2af', 'Scroll tabs left')}
          </TooltipContent>
        </Tooltip>
      ) : null}
      {/* Keep drag siblings anchored; only the insertion bar moves. */}
      <WindowedTabStrip
        stripRef={tabStripRef}
        subscribeToStripResize={subscribeToStripResize}
        sortableIds={sortableIds}
        activeVisibleTabId={activeVisibleTabId}
        renderStrip={(segments) => (
          <div
            // Why: tabs are the only drag source, so a narrow pane clips the "+" before the last tab sliver.
            className={`group/tab-strip relative flex min-h-0 w-max max-w-full ${stripSizeClassName(strip)}`}
          >
            {/* Why an unscrolled pill-height box owns no-drag, not the pills: Chromium reports app-region boxes unclipped by overflow, so scrolled-out pills would cut holes in neighboring drag areas. */}
            <div
              aria-hidden
              className="titlebar-no-drag pointer-events-none absolute inset-0 my-auto h-pill"
            />
            <div
              ref={tabStripRef}
              // Tab drags clip drop targets to this box (tab-drag-collision.ts).
              data-tab-strip-scroller=""
              // Why initial, not none (which computes to no-drag): scrolled tabs must emit no app-region box at all.
              className={`terminal-tab-strip flex h-full min-w-0 max-w-full flex-1 items-center gap-tab-strip-gap overflow-x-auto overflow-y-hidden [-webkit-app-region:initial] ${
                strip.stripHasTabs ? 'px-tab-strip-inset' : ''
              }`}
            >
              {renderItems(segments)}
              {clientHostedBrowserRows.length > 0 ? (
                <ClientHostedBrowserTabRows
                  rows={clientHostedBrowserRows}
                  worktreeId={worktreeId}
                  groupId={resolvedGroupId}
                  groupActiveTabId={props.groupActiveTabId ?? null}
                />
              ) : null}
            </div>
            {strip.edgeDropIndicator ? (
              <div
                aria-hidden
                // Inset by the bar's own outward offset, so it lands just inside the strip's edge.
                className={`pointer-events-none absolute inset-x-[calc(var(--tab-strip-gap)/2_+_2px)] inset-y-0 my-auto h-pill ${getDropIndicatorClasses(strip.edgeDropIndicator)}`}
              />
            ) : null}
            <TabStripScrollIndicator
              hasOverflow={tabStripOverflowState.hasOverflow}
              scrollContainerRef={tabStripRef}
              subscribeToStripResize={subscribeToStripResize}
              disabled={tabStripDragScroll.isTabDragActive}
              // Why: the thumb signals overflow when the chevrons are hidden.
              idleClassName="@max-[260px]/tab-strip:opacity-100"
            />
          </div>
        )}
      />
      {tabStripOverflowState.hasOverflow ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-xs"
              className="mx-0.5 my-auto h-pill w-5 @max-[260px]/tab-strip:hidden"
              style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
              aria-label={t('auto.components.tab.bar.TabBar.232e075b07', 'Scroll tabs right')}
              aria-disabled={!tabStripOverflowState.canScrollEnd}
              disabled={!tabStripDragScroll.isTabDragActive && !tabStripOverflowState.canScrollEnd}
              onClick={() => scrollTabStrip('end')}
              onPointerEnter={tabStripDragScroll.onDragScrollEndEnter}
              onPointerLeave={tabStripDragScroll.onDragScrollLeave}
            >
              <ChevronRight className="size-3.5" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={6}>
            {t('auto.components.tab.bar.TabBar.232e075b07', 'Scroll tabs right')}
          </TooltipContent>
        </Tooltip>
      ) : null}
      <DropdownMenu
        open={newTabMenuOpen}
        onOpenChange={setNewTabMenuOpen}
        // Why: modal would disable body pointer events, making the Mobile Emulator "Hide" re-enable toast unclickable.
        modal={false}
      >
        <DropdownMenuTrigger asChild>
          {/* Why: "+" hides whole rather than clip, so Tab never lands on it (rendered-tab-strip.ts). */}
          <button
            className={`my-auto flex h-pill w-pill shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-pill-hover-bg hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring forced-colors:focus-visible:outline-solid! forced-colors:focus-visible:outline-2! forced-colors:focus-visible:outline-offset-1! forced-colors:focus-visible:outline-[Highlight]! ${
              !strip.stripHasTabs
                ? 'ml-tab-strip-inset'
                : tabStripOverflowState.hasOverflow
                  ? 'ml-0.5'
                  : ''
            } ${newTabButtonHideClassName(strip)}`}
            style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
            title={t('auto.components.tab.bar.TabBar.b1a132357f', 'New tab')}
            aria-label={t('auto.components.tab.bar.TabBar.b1a132357f', 'New tab')}
            data-contextual-tour-target="tab-create-menu"
            onPointerEnter={() =>
              warmTabBarNewTabMenu({
                worktreeId: props.worktreeId,
                showAgentLaunchItems: props.showAgentLaunchItems
              })
            }
            onFocus={() =>
              warmTabBarNewTabMenu({
                worktreeId: props.worktreeId,
                showAgentLaunchItems: props.showAgentLaunchItems
              })
            }
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
        </DropdownMenuTrigger>
        <TabBarNewTabMenuContentHost
          props={props}
          runtime={runtime}
          createMenu={createMenu}
          activeUnifiedTabId={itemProjection.activeUnifiedTabId}
          activeClientHostedBrowserRowId={activeClientHostedBrowserRowId}
          bot={bot}
          sharedBot={sharedBot}
          botGroup={botGroup}
        />
      </DropdownMenu>
    </div>
  )
}
