import React from 'react'
import { ArrowUpDown, X } from 'lucide-react'
import type { ActiveRightSidebarTab } from '../../../../../shared/ui-chrome/ui-chrome-types'
import type { CheckStatus as CoarseCheckStatus } from '../../../../../shared/github/pull-requests/pull-request-types'
import { cn } from '@/lib/class-names'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { keepPaneFocusPressProps } from '@/lib/overlay-interaction/focus-keeping-press'
import {
  ACTIVITY_BAR_STATUS_DOT_COLOR,
  type ActivityBarItem
} from '../activity-bar/activity-bar-buttons'

type CheckStatus = CoarseCheckStatus | 'cancelled'

export function RightSidebarSecondaryHeader({
  items,
  primaryTab,
  secondaryTab,
  checksStatus,
  onSelectSecondaryTab,
  onSwap,
  onClose
}: {
  items: ActivityBarItem[]
  primaryTab: ActiveRightSidebarTab
  secondaryTab: ActiveRightSidebarTab
  checksStatus: CheckStatus | null
  onSelectSecondaryTab: (tab: ActiveRightSidebarTab) => void
  onSwap: () => void
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const swapLabel = t(
    'auto.components.right.sidebar.split.swapPanels',
    'Swap upper and lower panels'
  )
  const closeLabel = t('auto.components.right.sidebar.split.closeLowerPanel', 'Close lower panel')

  return (
    <div
      data-right-sidebar-secondary-header=""
      className="flex h-8 min-h-8 shrink-0 items-center justify-between gap-1 border-b border-sidebar-border bg-sidebar px-1.5"
    >
      <TooltipProvider>
        <div
          className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto scrollbar-none"
          role="tablist"
          aria-label={t(
            'auto.components.right.sidebar.split.lowerPanelTabs',
            'Lower sidebar panel tabs'
          )}
        >
          {items.map((item) => {
            const Icon = item.icon
            const isActive = item.id === secondaryTab
            const isPrimary = item.id === primaryTab
            const status = item.statusIndicator ?? (item.id === 'checks' ? checksStatus : null)
            const name = item.accessibleTitle ?? item.title
            const tooltipText = isPrimary
              ? t(
                  'auto.components.right.sidebar.split.swapWithTab',
                  '{{name}} (click to swap with upper panel)',
                  { name }
                )
              : name

            return (
              <Tooltip key={item.id}>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    aria-label={name}
                    data-secondary-tab-id={item.id}
                    onClick={() => onSelectSecondaryTab(item.id)}
                    {...keepPaneFocusPressProps}
                    className={cn(
                      'relative flex h-6 w-7 shrink-0 items-center justify-center rounded-md transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
                      isActive
                        ? 'bg-pill-active-bg text-tab-active-foreground'
                        : isPrimary
                          ? 'text-muted-foreground/45 hover:bg-pill-hover-bg hover:text-tab-active-foreground'
                          : 'text-tab-inactive-foreground hover:bg-pill-hover-bg hover:text-tab-active-foreground'
                    )}
                  >
                    <Icon size={14} />
                    {status && status !== 'neutral' && status !== 'success' && (
                      <span
                        className={cn(
                          'absolute top-0.5 right-0.5 size-1.5 rounded-full',
                          ACTIVITY_BAR_STATUS_DOT_COLOR[status]
                        )}
                      />
                    )}
                  </button>
                </TooltipTrigger>
                <TooltipContent side="top" sideOffset={4}>
                  {tooltipText}
                </TooltipContent>
              </Tooltip>
            )
          })}
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                data-right-sidebar-split-swap=""
                onClick={onSwap}
                {...keepPaneFocusPressProps}
                aria-label={swapLabel}
                className="flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              >
                <ArrowUpDown className="size-3.5" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4}>
              {swapLabel}
            </TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                data-right-sidebar-split-close=""
                onClick={onClose}
                {...keepPaneFocusPressProps}
                aria-label={closeLabel}
                className="flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              >
                <X className="size-3.5" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4}>
              {closeLabel}
            </TooltipContent>
          </Tooltip>
        </div>
      </TooltipProvider>
    </div>
  )
}
