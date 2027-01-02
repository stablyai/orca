import React, { useState } from 'react'
import { Ellipsis } from 'lucide-react'
import {
  APP_RAIL_DESTINATION_IDS,
  railDestinationLabel
} from '@/components/app-rail/app-rail-layout'
import { nextAppRailFocusIndex } from '@/components/app-rail/app-rail-roving-focus'
import {
  PLUGIN_PAGE_DRAG_CLASSES,
  PLUGIN_PAGE_MORE_DROP_CLASSES,
  PluginPageFailedDot,
  PluginPageIcon
} from '@/components/plugins/pages/PluginPageIcons'
import {
  PluginPageMenu,
  PluginPageMoreRow,
  movePluginPageByKey
} from '@/components/plugins/pages/PluginPageMenu'
import { pluginPageLayout } from '@/components/plugins/pages/plugin-page-arrangement'
import { startPluginPageDrag } from '@/components/plugins/pages/plugin-page-drag'
import { canPinWebsites } from '@/lib/websites/website-page-access'
import { PinWebsiteMenuItem } from '@/components/plugins/pages/PinWebsiteMenuItem'
import {
  focusPluginPageIcon,
  openPluginPage,
  pluginPageLabeler,
  pluginPageName,
  setPluginPageHidden,
  useOpenPluginPage,
  usePluginPages
} from '@/components/plugins/pages/plugin-pages'
import { getTopActivityBarLayout } from '@/components/right-sidebar/activity-bar/activity-bar-overflow'
import { ContextMenuTrigger } from '@/components/ui/context-menu'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useHighlightedNavPage } from './sidebar-nav-controls'

// Every part is conditional: an always-present pseudo-element would take up room in the button.
const ROW_LINE_CLASSES =
  "data-[drop=before]:before:absolute data-[drop=before]:before:inset-y-0 data-[drop=before]:before:-left-0.5 data-[drop=before]:before:w-0.5 data-[drop=before]:before:rounded-full data-[drop=before]:before:bg-theme-accent data-[drop=before]:before:content-[''] data-[drop=after]:after:absolute data-[drop=after]:after:inset-y-0 data-[drop=after]:after:-right-0.5 data-[drop=after]:after:w-0.5 data-[drop=after]:after:rounded-full data-[drop=after]:after:bg-theme-accent data-[drop=after]:after:content-['']"
/** The sidebar navigation's side padding, then the row's own. */
const ROW_PADDING_PX = 16 + 4

const ROVING_KEYS: Record<string, string> = {
  ArrowLeft: 'ArrowUp',
  ArrowRight: 'ArrowDown',
  Home: 'Home',
  End: 'End'
}

/** Plugin page icons below Search while the app rail is off; nothing without a page to show or restore. */
export function PluginPageIconRow(): React.JSX.Element | null {
  const t = useTranslate()
  const { shown, hidden } = usePluginPages()
  const sidebarWidth = useAppStoreKey('sidebarWidth')
  const openTabKey = useOpenPluginPage()?.tabKey ?? null
  const highlighted = useHighlightedNavPage() === 'plugins'
  const [focused, setFocused] = useState<string | null>(null)
  const [moreOpen, setMoreOpen] = useState(false)
  if (shown.length === 0 && hidden.length === 0) {
    return null
  }
  const label = pluginPageLabeler(
    [...shown, ...hidden],
    APP_RAIL_DESTINATION_IDS.map((id) => railDestinationLabel(id, t))
  )
  const open = shown.find((page) => page.tabKey === openTabKey)?.tabKey ?? null
  const fitted = getTopActivityBarLayout(
    shown.map((page) => ({ id: page.tabKey, title: label(page), labeledTab: true })),
    sidebarWidth,
    open ?? 'explorer',
    ROW_PADDING_PX,
    undefined,
    hidden.length > 0 || canPinWebsites()
  )
  const layout = pluginPageLayout(
    shown.map((page) => page.tabKey),
    new Set<string>(fitted.visibleItems.map((item) => item.id)),
    open
  )
  const hasMore = layout.more.length > 0 || hidden.length > 0 || canPinWebsites()
  const tabStop =
    focused !== null && (layout.visible.includes(focused) || (focused === 'more' && hasMore))
      ? focused
      : (open ?? layout.visible[0] ?? 'more')
  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (movePluginPageByKey(event, layout, false) || event.altKey) {
      return
    }
    const buttons = [...event.currentTarget.querySelectorAll('button')]
    const button = event.target instanceof Element ? event.target.closest('button') : null
    const index = button ? buttons.indexOf(button) : -1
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
            <PluginPageMenu key={page.tabKey} tabKey={page.tabKey} layout={layout} vertical={false}>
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
                      onClick={() => void openPluginPage(page.tabKey)}
                      className={cn(
                        'relative flex h-7 min-w-7 items-center gap-2 rounded-md px-1.5 text-[13px] font-medium tracking-tight outline-none transition-colors focus-visible:ring-2 focus-visible:ring-muted-foreground',
                        current
                          ? 'bg-worktree-sidebar-accent text-worktree-sidebar-accent-foreground'
                          : 'text-worktree-sidebar-foreground/60 hover:bg-worktree-sidebar-foreground/8',
                        named ? 'shrink' : 'shrink-0',
                        PLUGIN_PAGE_DRAG_CLASSES,
                        ROW_LINE_CLASSES
                      )}
                    >
                      <PluginPageIcon page={page} size={16} />
                      {named ? <span className="min-w-0 truncate">{label(page)}</span> : null}
                      <PluginPageFailedDot tabKey={page.tabKey} />
                    </button>
                  </ContextMenuTrigger>
                </TooltipTrigger>
                <TooltipContent side="bottom">{pluginPageName(page)}</TooltipContent>
              </Tooltip>
            </PluginPageMenu>
          )
        })}
      {hasMore ? (
        <DropdownMenu modal={false} open={moreOpen} onOpenChange={setMoreOpen}>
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
                document.activeElement?.matches(
                  '[data-plugin-page-title], button[data-plugin-page]'
                )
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
                  closeMore={() => setMoreOpen(false)}
                >
                  <DropdownMenuItem onSelect={() => void openPluginPage(page.tabKey)}>
                    <PluginPageIcon page={page} size={14} />
                    {label(page)}
                  </DropdownMenuItem>
                </PluginPageMoreRow>
              ))}
            {hidden.map((page) => (
              <DropdownMenuItem
                key={page.tabKey}
                onSelect={() => {
                  setPluginPageHidden(page.tabKey, false)
                  focusPluginPageIcon(page.tabKey)
                }}
              >
                <PluginPageIcon page={page} size={14} />
                <span className="text-muted-foreground">
                  {t('activityBar.show', 'Show {{name}}', { name: label(page) })}
                </span>
              </DropdownMenuItem>
            ))}
            {canPinWebsites() && (layout.more.length > 0 || hidden.length > 0) ? (
              <DropdownMenuSeparator />
            ) : null}
            <PinWebsiteMenuItem />
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </div>
  )
}
