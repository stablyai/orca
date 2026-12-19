import React, { lazy, Suspense } from 'react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { ActivePluginStatusBarItem } from '@/store/plugins/status-bar/plugin-status-bar-items'

const PluginPanel = lazy(() => import('../../right-sidebar/plugin-panels/PluginPanel'))

export function PluginPanelStatusBarItem({
  item,
  tabKey,
  className,
  children
}: {
  item: ActivePluginStatusBarItem
  tabKey: string
  className: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <Popover>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <button
              type="button"
              className={className}
              data-tone={item.tone}
              data-pressable="true"
              aria-label={item.text ? `${item.text}, ${item.tooltip}` : item.tooltip}
            >
              {children}
            </button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {item.tooltip}
        </TooltipContent>
      </Tooltip>
      <PopoverContent
        side="top"
        sideOffset={8}
        className="flex h-96 w-80 flex-col overflow-hidden p-0"
      >
        <Suspense fallback={null}>
          <PluginPanel tabKey={tabKey} />
        </Suspense>
      </PopoverContent>
    </Popover>
  )
}
