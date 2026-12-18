import React, { useRef, useState } from 'react'
import { Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { BOT_SIDEBAR_TAB_MAX_COUNT } from '../../../../shared/bots/bot-sidebar-tabs'
import { BOT_SIDEBAR_TAB_BUTTON_BASE, BotSidebarTabItem } from './BotSidebarTabItem'
import { BotSidebarTabsOverflowMenu } from './BotSidebarTabsOverflowMenu'
import { useBotSidebarTabOverflow } from './use-bot-sidebar-tab-overflow'
import { useBotSidebarTabReorder } from './use-bot-sidebar-tab-reorder'
import type { BotSidebarTabMeta } from './use-bot-sidebar-tab-signals'
import type { useBotSidebarTabsController } from './use-bot-sidebar-tabs-controller'

const EMPTY_META: BotSidebarTabMeta = { count: 0, signal: null }

/** Compact horizontal filter tab strip under the Bots header; hidden when no custom tabs exist. */
export function BotSidebarTabsBar({
  controller,
  allCount
}: {
  controller: ReturnType<typeof useBotSidebarTabsController>
  allCount: number
}): React.JSX.Element | null {
  const {
    tabIdPrefix,
    tabPanelId,
    tabs,
    activeTabId,
    metaByTabId,
    selectTab: onSelectTab,
    renameTab: onRenameTab,
    deleteTab: onDeleteTab,
    reorderTab: onReorderTab
  } = controller
  const dropTargetTabId = controller.tabDrop.dropTargetTabId
  const onCreateTab = (): void => controller.setTabDialog({ mode: 'create' })
  const onManageTabs = (): void => controller.setManageTabsOpen(true)
  const onEditTab = (tab: (typeof tabs)[number]): void =>
    controller.setTabDialog({ mode: 'edit', tab })
  const t = useTranslate()
  const tabListRef = useRef<HTMLDivElement>(null)
  const barRef = useRef<HTMLDivElement>(null)
  const [renamingTabId, setRenamingTabId] = useState<string | null>(null)
  const overflow = useBotSidebarTabOverflow({ barRef, tabs, activeTabId, metaByTabId })
  const { draggingTabId, dropIndicatorX, startTabReorder, consumeSuppressedClick } =
    useBotSidebarTabReorder({
      barRef,
      tabCount: tabs.length,
      disabled: renamingTabId !== null,
      onReorderTab,
      onScrollSync: overflow.sync
    })

  const handleTabListKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (renamingTabId !== null) {
      return
    }
    const list = tabListRef.current
    if (!list || !(event.target instanceof HTMLButtonElement)) {
      return
    }
    const buttons = [...list.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
    const currentIndex = buttons.indexOf(event.target)
    if (currentIndex === -1) {
      return
    }
    let nextIndex: number | null = null
    if (event.key === 'ArrowRight') {
      nextIndex = (currentIndex + 1) % buttons.length
    } else if (event.key === 'ArrowLeft') {
      nextIndex = (currentIndex - 1 + buttons.length) % buttons.length
    } else if (event.key === 'Home') {
      nextIndex = 0
    } else if (event.key === 'End') {
      nextIndex = buttons.length - 1
    }
    if (nextIndex === null) {
      return
    }
    event.preventDefault()
    const nextButton = buttons[nextIndex]
    nextButton?.focus()
    nextButton?.click()
  }

  if (tabs.length === 0) {
    return null
  }

  const allActive = activeTabId === null
  const atLimit = tabs.length >= BOT_SIDEBAR_TAB_MAX_COUNT
  const newTabLabel = t('bots.tabs.newTab', 'New tab')

  return (
    <div data-bot-sidebar-tabs="" className="flex shrink-0 items-center gap-0.5 px-2 pb-1.5">
      <div
        ref={tabListRef}
        role="tablist"
        aria-label={t('bots.tabs.listLabel', 'Bot tabs')}
        className="flex min-w-0 flex-1 items-center gap-1"
        onKeyDown={handleTabListKeyDown}
      >
        {/* Pinned All tab stays one click away even when custom tabs scroll horizontally. */}
        <button
          id={`${tabIdPrefix}-all`}
          type="button"
          role="tab"
          aria-selected={allActive}
          aria-controls={tabPanelId}
          tabIndex={allActive ? 0 : -1}
          data-bot-sidebar-tab-all=""
          className={cn(
            BOT_SIDEBAR_TAB_BUTTON_BASE,
            allActive
              ? 'border-worktree-sidebar-border bg-worktree-sidebar-accent text-worktree-sidebar-accent-foreground shadow-xs'
              : 'border-transparent text-muted-foreground hover:bg-worktree-sidebar-accent/70 hover:text-worktree-sidebar-accent-foreground'
          )}
          onClick={() => onSelectTab(null)}
        >
          <span>{t('bots.tabs.all', 'All')}</span>
          <span className="text-3xs text-muted-foreground tabular-nums">{allCount}</span>
        </button>

        <div className="relative flex min-w-0 flex-1 items-center">
          <div
            ref={barRef}
            data-bot-sidebar-tabs-track=""
            className="scrollbar-none relative flex min-w-0 flex-1 items-center gap-1 overflow-x-auto"
            onScroll={overflow.sync}
          >
            {tabs.map((tab, index) => (
              <BotSidebarTabItem
                key={tab.id}
                id={`${tabIdPrefix}-${tab.id}`}
                panelId={tabPanelId}
                tab={tab}
                index={index}
                tabCount={tabs.length}
                isActive={activeTabId === tab.id}
                isDropTarget={dropTargetTabId === tab.id}
                isDragging={draggingTabId === tab.id}
                renaming={renamingTabId === tab.id}
                meta={metaByTabId.get(tab.id) ?? EMPTY_META}
                onStartRename={() => setRenamingTabId(tab.id)}
                onCancelRename={() => setRenamingTabId(null)}
                onCommitRename={(name) => {
                  setRenamingTabId(null)
                  onRenameTab(tab.id, name)
                }}
                onSelect={() => {
                  if (consumeSuppressedClick(tab.id)) {
                    return
                  }
                  onSelectTab(tab.id)
                }}
                onEdit={() => onEditTab(tab)}
                onMove={(toIndex) => onReorderTab(tab.id, toIndex)}
                onManageTabs={onManageTabs}
                onDelete={() => onDeleteTab(tab)}
                onPointerDown={(event) => startTabReorder(event, tab.id, index)}
              />
            ))}
            {dropIndicatorX !== null ? (
              <div
                role="presentation"
                aria-hidden
                className="pointer-events-none absolute top-0.5 bottom-0.5 z-20 flex w-2 -translate-x-1/2 flex-col items-center"
                style={{ left: `${dropIndicatorX}px` }}
              >
                <span className="size-1.5 shrink-0 rounded-full bg-worktree-sidebar-ring shadow-[0_0_0_1.5px_var(--worktree-sidebar)]" />
                <span className="w-0.5 flex-1 rounded-full bg-worktree-sidebar-ring shadow-[0_0_0_1.5px_var(--worktree-sidebar)]" />
                <span className="size-1.5 shrink-0 rounded-full bg-worktree-sidebar-ring shadow-[0_0_0_1.5px_var(--worktree-sidebar)]" />
              </div>
            ) : null}
          </div>
          {overflow.left ? (
            <span
              aria-hidden
              className="pointer-events-none absolute inset-y-0 left-0 w-4 bg-linear-to-r from-worktree-sidebar to-transparent"
            />
          ) : null}
          {overflow.right ? (
            <span
              aria-hidden
              className="pointer-events-none absolute inset-y-0 right-0 w-4 bg-linear-to-l from-worktree-sidebar to-transparent"
            />
          ) : null}
        </div>
      </div>

      {overflow.hasOverflow ? (
        <BotSidebarTabsOverflowMenu
          tabs={tabs}
          activeTabId={activeTabId}
          allCount={allCount}
          metaByTabId={metaByTabId}
          hiddenSignal={overflow.hiddenSignal}
          canCreateTab={!atLimit}
          onSelectTab={onSelectTab}
          onManageTabs={onManageTabs}
          onCreateTab={onCreateTab}
        />
      ) : null}

      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost-muted"
            size="icon-xs"
            disabled={atLimit}
            className="size-6 shrink-0"
            aria-label={newTabLabel}
            onClick={onCreateTab}
          >
            <Plus className="size-3" />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={4}>
          {newTabLabel}
        </TooltipContent>
      </Tooltip>
    </div>
  )
}
