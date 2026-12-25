import React from 'react'
import { Activity, AlertTriangle } from 'lucide-react'
import { PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { useLocalSystemUsage } from '../use-local-system-usage'
import { STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS } from '../../composition/status-bar-context-menu-policy'

export function focusResourceManagerTrigger(): void {
  document.querySelector<HTMLElement>('[data-resource-manager-trigger]')?.focus()
}

export function ResourceUsageStatusTrigger({
  windowVisible,
  daemonUnreachable,
  resourceManagerAriaLabel,
  spaceScanReady,
  commitToneClass,
  triggerSessionCount,
  orphanCount,
  resourceManagerTooltipLines,
  onIntent
}: {
  windowVisible: boolean
  daemonUnreachable: boolean
  resourceManagerAriaLabel: string
  spaceScanReady: boolean
  commitToneClass: string | null
  triggerSessionCount: number | null
  orphanCount: number
  resourceManagerTooltipLines: { id: string; text: string; emphasized: boolean }[]
  /** Hover or focus: load the popover body before the click that opens it. */
  onIntent?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const usageId = React.useId()
  const usage = useLocalSystemUsage(windowVisible && !isPairedWebClientWindow())
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <PopoverTrigger asChild>
          <button
            type="button"
            data-resource-manager-trigger=""
            aria-describedby={usage ? usageId : undefined}
            {...STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS}
            className="relative inline-flex items-center gap-1.5 cursor-pointer rounded px-1 py-0.5 hover:bg-accent/70"
            onPointerEnter={onIntent}
            onFocus={onIntent}
            aria-label={
              daemonUnreachable
                ? t(
                    'auto.components.status.bar.ResourceUsageStatusSegment.59f178fe11',
                    '{{value0}}, daemon unreachable',
                    { value0: resourceManagerAriaLabel }
                  )
                : resourceManagerAriaLabel
            }
          >
            {spaceScanReady ? (
              <span
                className="absolute -right-0.5 -top-0.5 size-1.5 rounded-full bg-primary"
                aria-hidden="true"
              />
            ) : null}
            <Activity className={cn('size-3', commitToneClass ?? 'text-muted-foreground')} />
            <span className="text-[11px] tabular-nums text-muted-foreground empty:hidden">
              {triggerSessionCount}
              {orphanCount > 0 && (
                <span className="ml-0.5 text-status-warning-text">({orphanCount})</span>
              )}
            </span>
            {usage && (
              <>
                <span className="text-2xs tabular-nums text-muted-foreground">{usage.label}</span>
                <span id={usageId} className="sr-only">
                  {usage.detail}
                </span>
              </>
            )}
            {daemonUnreachable && (
              <AlertTriangle
                className="size-3 text-yellow-500"
                aria-label={t(
                  'auto.components.status.bar.ResourceUsageStatusSegment.ca95d077db',
                  'Daemon unreachable'
                )}
              />
            )}
          </button>
        </PopoverTrigger>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={6}>
        <div className="space-y-0.5">
          {usage && <div>{usage.detail}</div>}
          {resourceManagerTooltipLines.map((line) => (
            <div key={line.id} className={line.emphasized ? 'text-primary' : ''}>
              {line.text}
            </div>
          ))}
        </div>
      </TooltipContent>
    </Tooltip>
  )
}
