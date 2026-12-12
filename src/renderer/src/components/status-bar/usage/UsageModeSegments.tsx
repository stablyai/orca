import React from 'react'
import { DropdownMenuRadioGroup, DropdownMenuRadioItem } from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { useExclusiveUsageTooltip } from './use-exclusive-usage-tooltip'
import type { StatusBarUsageMode } from '../../../../../shared/status-bar/status-bar-usage-mode'

/** Detailed/Compact as menu radio items, so the menu's arrow keys reach them and Enter or Space picks one. */
export function UsageModeSegments({
  value,
  onChange
}: {
  value: StatusBarUsageMode
  onChange: (mode: StatusBarUsageMode) => void
}): React.JSX.Element {
  const t = useTranslate()
  const options: { value: StatusBarUsageMode; label: string; tooltip: string }[] = [
    {
      value: 'verbose',
      label: t('auto.components.status.bar.UsageRosterPanel.detailed', 'Detailed'),
      tooltip: t(
        'auto.components.status.bar.UsageRosterPanel.detailedTooltip',
        'Full usage with bars, labels, and percentages'
      )
    },
    {
      value: 'compact',
      label: t('auto.components.status.bar.UsageRosterPanel.compact', 'Compact'),
      tooltip: t(
        'auto.components.status.bar.UsageRosterPanel.compactTooltip',
        'Condensed usage: one summary per provider'
      )
    }
  ]
  return (
    <div className="flex w-full items-center rounded-md border border-border bg-background/50 p-0.5">
      <DropdownMenuRadioGroup
        value={value}
        onValueChange={(next) => {
          const mode = options.find((option) => option.value === next)?.value
          if (mode) {
            onChange(mode)
          }
        }}
        aria-label={t(
          'auto.components.status.bar.UsageRosterPanel.footerDetailAria',
          'Usage footer detail'
        )}
        className="flex w-full items-center"
      >
        {options.map((option) => (
          <UsageModeSegment key={option.value} {...option} />
        ))}
      </DropdownMenuRadioGroup>
    </div>
  )
}

/** Hover-only tooltip: the labels speak for themselves, and a focus tooltip covers the next row. */
function UsageModeSegment({
  value,
  label,
  tooltip
}: {
  value: StatusBarUsageMode
  label: string
  tooltip: string
}): React.JSX.Element {
  // Set by a pointer move on the segment; cleared by leaving it or by focus a move did not cause.
  const pointerOpenRef = React.useRef(false)
  const movingRef = React.useRef(false)
  const [open, setOpen] = React.useState(false)
  useExclusiveUsageTooltip(open, () => setOpen(false))
  return (
    // Why controlled: Radix also opens on focus, even with a pointer parked on the segment; only an
    // open that a pointer move on this segment started may show it. A hover focuses the menu item
    // inside that same move, so only focus outside a move (keyboard) revokes it.
    <Tooltip open={open} onOpenChange={(next) => setOpen(next && pointerOpenRef.current)}>
      <TooltipTrigger
        asChild
        onFocus={() => {
          if (!movingRef.current) {
            pointerOpenRef.current = false
          }
        }}
        onPointerMove={() => {
          pointerOpenRef.current = true
          movingRef.current = true
          queueMicrotask(() => {
            movingRef.current = false
          })
        }}
        onPointerLeave={() => {
          pointerOpenRef.current = false
        }}
      >
        <DropdownMenuRadioItem
          variant="segment"
          value={value}
          // Why: keep the menu open so the new density shows right away.
          onSelect={(event) => event.preventDefault()}
        >
          {label}
        </DropdownMenuRadioItem>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {tooltip}
      </TooltipContent>
    </Tooltip>
  )
}
