import React, { useState } from 'react'
import { Ellipsis } from 'lucide-react'
import { nextAppRailFocusIndex } from '@/components/app-rail/app-rail-roving-focus'
import { APP_RAIL_ICON_SIZE, AppRailButton, RailItem } from '@/components/app-rail/AppRailButton'
import { getTopActivityBarLayout } from '@/components/right-sidebar/activity-bar/activity-bar-overflow'
import {
  pluginPanelAccessibleTitle,
  resolvePluginPanelIcon
} from '@/components/right-sidebar/plugin-panels/plugin-panel-activity-items'
import { useHighlightedNavPage } from '@/components/sidebar/chrome/sidebar-nav-controls'
import { ContextMenuTrigger } from '@/components/ui/context-menu'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useAppStore } from '@/store/index'
import {
  usePluginPanelsStore,
  type ActivePluginPanel
} from '@/store/plugins/catalog/plugin-contribution-catalog'
import { selectOpenPluginPage } from '@/store/slices/ui/workspace-navigation-history'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { PluginPageMenu, PluginPageMoreRow, movePluginPageByKey } from './PluginPageMenu'
import { pluginPageLayout, type PluginPageLayout } from './plugin-page-arrangement'
import { startPluginPageDrag } from './plugin-page-drag'
import {
  focusPluginPageIcon,
  openPluginPage,
  setPluginPageHidden,
  usePluginPages
} from './plugin-pages'

const DRAG_CLASSES =
  'touch-none data-dragging:z-10 data-dragging:bg-popover data-dragging:text-foreground data-dragging:shadow-md'
// Every part is conditional: an always-present pseudo-element would take up room in the button.
const ROW_LINE_CLASSES =
  "data-[drop=before]:before:absolute data-[drop=before]:before:inset-y-0 data-[drop=before]:before:-left-0.5 data-[drop=before]:before:w-0.5 data-[drop=before]:before:rounded-full data-[drop=before]:before:bg-blue-500 data-[drop=before]:before:content-[''] data-[drop=after]:after:absolute data-[drop=after]:after:inset-y-0 data-[drop=after]:after:-right-0.5 data-[drop=after]:after:w-0.5 data-[drop=after]:after:rounded-full data-[drop=after]:after:bg-blue-500 data-[drop=after]:after:content-['']"
const RAIL_LINE_CLASSES =
  "data-[drop=before]:before:absolute data-[drop=before]:before:inset-x-0 data-[drop=before]:before:-top-2 data-[drop=before]:before:h-0.5 data-[drop=before]:before:rounded-full data-[drop=before]:before:bg-blue-500 data-[drop=before]:before:content-[''] data-[drop=after]:after:absolute data-[drop=after]:after:inset-x-0 data-[drop=after]:after:-bottom-2 data-[drop=after]:after:h-0.5 data-[drop=after]:after:rounded-full data-[drop=after]:after:bg-blue-500 data-[drop=after]:after:content-['']"
export const PLUGIN_PAGE_MORE_DROP_CLASSES =
  'data-[drop=into]:bg-blue-500/20 data-[drop=into]:text-foreground data-[drop=into]:ring-2 data-[drop=into]:ring-blue-500'
/** The sidebar navigation's side padding, then the row's own. */
const ROW_PADDING_PX = 16 + 4

const pluginPageName = (page: ActivePluginPanel): string =>
  pluginPanelAccessibleTitle(page.pluginName.trim() || page.pluginKey, page.title)

export function PluginPageIcon({
  page,
  size
}: {
  page: ActivePluginPanel
  size: number
}): React.JSX.Element {
  return React.createElement(resolvePluginPanelIcon(page.icon, page.iconPath), { size })
}

function FailedDot({ tabKey }: { tabKey: string }): React.JSX.Element | null {
  const failed = usePluginPanelsStore((state) => state.panelErrors[tabKey] === true)
  return failed ? (
    <span aria-hidden className="absolute top-0.5 right-0.5 size-1.5 rounded-full bg-rose-500" />
  ) : null
}

/** One plugin page on the app rail. */
export function PluginPageRailIcon({
  page,
  layout,
  tabStop
}: {
  page: ActivePluginPanel
  layout: PluginPageLayout
  tabStop: boolean
}): React.JSX.Element {
  const name = pluginPageName(page)
  return (
    <PluginPageMenu tabKey={page.tabKey} layout={layout} vertical>
      <RailItem tooltip={name}>
        <ContextMenuTrigger asChild>
          <AppRailButton
            itemId={page.tabKey}
            data-plugin-page={page.tabKey}
            aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
            label={name}
            active={layout.open === page.tabKey}
            tabStop={tabStop}
            className={cn('relative', DRAG_CLASSES, RAIL_LINE_CLASSES)}
            icon={
              <>
                <PluginPageIcon page={page} size={APP_RAIL_ICON_SIZE} />
                <FailedDot tabKey={page.tabKey} />
              </>
            }
            onClick={() => openPluginPage(page.tabKey)}
          />
        </ContextMenuTrigger>
      </RailItem>
    </PluginPageMenu>
  )
}

const ROVING_KEYS: Record<string, string> = {
  ArrowLeft: 'ArrowUp',
  ArrowRight: 'ArrowDown',
  Home: 'Home',
  End: 'End'
}

/** Plugin page icons below Search while the app rail is off; nothing without a page to show. */
export function PluginPageIcons(): React.JSX.Element | null {
  const t = useTranslate()
  const { shown, hidden } = usePluginPages()
  const sidebarWidth = useAppStoreKey('sidebarWidth')
  const openTabKey = useAppStore((state) => selectOpenPluginPage(state)?.tabKey ?? null)
  const highlighted = useHighlightedNavPage() === 'plugins'
  const [focused, setFocused] = useState<string | null>(null)
  if (shown.length === 0) {
    return null
  }
  const open = shown.find((page) => page.tabKey === openTabKey)?.tabKey ?? null
  const fitted = getTopActivityBarLayout(
    shown.map((page) => ({ id: page.tabKey, title: page.title, labeledTab: true })),
    sidebarWidth,
    open ?? 'explorer',
    ROW_PADDING_PX,
    undefined,
    hidden.length > 0
  )
  const layout = pluginPageLayout(
    shown.map((page) => page.tabKey),
    new Set<string>(fitted.visibleItems.map((item) => item.id)),
    open
  )
  const hasMore = layout.more.length > 0 || hidden.length > 0
  const tabStop =
    focused !== null && (layout.visible.includes(focused) || (focused === 'more' && hasMore))
      ? focused
      : (open ?? layout.visible[0])
  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (movePluginPageByKey(event, layout, false) || event.altKey) {
      return
    }
    const buttons = [...event.currentTarget.querySelectorAll('button')]
    const index = buttons.findIndex((button) => button === event.target)
    const next =
      index === -1
        ? null
        : nextAppRailFocusIndex(ROVING_KEYS[event.key] ?? '', index, buttons.length)
    if (next !== null) {
      event.preventDefault()
      buttons[next].focus()
    }
  }
  const moreLabel = t('pluginPages.more', 'More plugin pages')
  return (
    <div
      role="toolbar"
      aria-label={t('pluginPages.toolbar', 'Plugin pages')}
      className="flex h-8 items-center gap-0.5 px-0.5"
      onKeyDownCapture={handleKeyDown}
      onPointerDown={(event) => startPluginPageDrag(event, layout, false)}
      onFocus={(event) => {
        const button = event.target.closest('button')
        if (button && event.currentTarget.contains(button)) {
          setFocused(button.dataset.pluginPage ?? 'more')
        }
      }}
    >
      {shown
        .filter((page) => layout.visible.includes(page.tabKey))
        .map((page) => {
          const current = highlighted && page.tabKey === open
          const named = !fitted.compactIds.has(page.tabKey)
          return (
            <PluginPageMenu
              key={page.tabKey}
              tabKey={page.tabKey}
              layout={layout}
              vertical={false}
            >
              <Tooltip>
                <TooltipTrigger asChild>
                  <ContextMenuTrigger asChild>
                    <button
                      type="button"
                      data-plugin-page={page.tabKey}
                      data-workspace-board-dismiss=""
                      tabIndex={tabStop === page.tabKey ? 0 : -1}
                      aria-label={pluginPageName(page)}
                      aria-current={current ? 'page' : undefined}
                      aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight"
                      onClick={() => openPluginPage(page.tabKey)}
                      className={cn(
                        'relative flex h-7 min-w-7 items-center gap-2 rounded-md px-1.5 text-[13px] font-medium tracking-tight outline-none transition-colors focus-visible:ring-2 focus-visible:ring-muted-foreground',
                        current
                          ? 'bg-worktree-sidebar-accent text-worktree-sidebar-accent-foreground'
                          : 'text-worktree-sidebar-foreground/60 hover:bg-worktree-sidebar-foreground/8',
                        named ? 'shrink' : 'shrink-0',
                        DRAG_CLASSES,
                        ROW_LINE_CLASSES
                      )}
                    >
                      <PluginPageIcon page={page} size={16} />
                      {named ? <span className="min-w-0 truncate">{page.title}</span> : null}
                      <FailedDot tabKey={page.tabKey} />
                    </button>
                  </ContextMenuTrigger>
                </TooltipTrigger>
                <TooltipContent side="bottom">{pluginPageName(page)}</TooltipContent>
              </Tooltip>
            </PluginPageMenu>
          )
        })}
      {hasMore ? (
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              data-plugin-pages-more=""
              tabIndex={tabStop === 'more' ? 0 : -1}
              aria-label={moreLabel}
              className={cn(
                'flex size-7 shrink-0 items-center justify-center rounded-md text-worktree-sidebar-foreground/60 outline-none transition-colors hover:bg-worktree-sidebar-foreground/8 focus-visible:ring-2 focus-visible:ring-muted-foreground data-[state=open]:bg-worktree-sidebar-foreground/8',
                PLUGIN_PAGE_MORE_DROP_CLASSES
              )}
            >
              <Ellipsis className="size-4" aria-hidden />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="start"
            onCloseAutoFocus={(event) => {
              // An opened page's title, or an icon moved out of here, already has focus.
              if (
                document.activeElement?.matches('[data-plugin-page-title], button[data-plugin-page]')
              ) {
                event.preventDefault()
              }
            }}
          >
            {shown
              .filter((page) => layout.more.includes(page.tabKey))
              .map((page) => (
                <PluginPageMoreRow
                  key={page.tabKey}
                  tabKey={page.tabKey}
                  layout={layout}
                  vertical={false}
                >
                  <DropdownMenuItem onSelect={() => openPluginPage(page.tabKey)}>
                    <PluginPageIcon page={page} size={14} />
                    {page.title}
                  </DropdownMenuItem>
                </PluginPageMoreRow>
              ))}
            {hidden.map((page) => (
              <DropdownMenuItem
                key={page.tabKey}
                className="text-muted-foreground"
                onSelect={() => {
                  setPluginPageHidden(page.tabKey, false)
                  focusPluginPageIcon(page.tabKey)
                }}
              >
                <PluginPageIcon page={page} size={14} />
                {t('activityBar.show', 'Show {{name}}', { name: page.title })}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </div>
  )
}
