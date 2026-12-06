import React from 'react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import type { RuntimeHostResourceNotice } from '../../host-connections/runtime-host-resources'
import {
  CPU_COLUMN_CLS,
  MEM_COLUMN_CLS,
  METRIC_COLUMNS_CLS,
  RESOURCE_ROW_CLS,
  ResourceRowLead
} from './resource-usage-metrics'

// Stripes read as "unknown"; an empty or zero cell would read as idle.
const UNKNOWN_MEMORY_STYLE: React.CSSProperties = {
  backgroundImage:
    'repeating-linear-gradient(135deg, color-mix(in srgb, var(--status-warning) 45%, transparent) 0 3px, transparent 3px 6px)'
}

/** A paired server whose resources are unknown, shaped like the project rows around it. */
export function HostNoticeRow({
  notice
}: {
  notice: RuntimeHostResourceNotice
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <div className={RESOURCE_ROW_CLS} tabIndex={0}>
          <ResourceRowLead level={0}>
            <span className="min-w-0 flex-1 truncate font-medium">{notice.hostLabel}</span>
          </ResourceRowLead>
          <div className={cn(METRIC_COLUMNS_CLS, 'text-muted-foreground')}>
            <span className={CPU_COLUMN_CLS}>—</span>
            <span className={cn(MEM_COLUMN_CLS, 'flex justify-end')}>
              <span
                className="block h-2.5 w-12 rounded-sm"
                style={UNKNOWN_MEMORY_STYLE}
                aria-hidden
              />
            </span>
          </div>
          <span className="sr-only">{notice.reason}</span>
        </div>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4} className="z-[70]">
        {notice.reason}
      </TooltipContent>
    </Tooltip>
  )
}
