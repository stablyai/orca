import React from 'react'
import { ChevronsDownUp, ChevronsUpDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ShortcutKeyCombo } from '@/components/ui/ShortcutKeyCombo'
import type { ShortcutKeyComboDetails } from '@/lib/keyboard/useShortcutLabel'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import {
  SIDEBAR_HEADER_FOLD_PIN_ATTRIBUTE,
  SIDEBAR_HEADER_FOLD_REVEAL_CLASS
} from '../../sidebar-header-reveal'

/** A section header's collapse-all toggle, revealed together with the header's fold chevron. */
export function SectionCollapseAllButton({
  allCollapsed,
  onToggle,
  collapseLabel,
  expandLabel,
  shortcut,
  announcing = false,
  toggleAttributes
}: {
  allCollapsed: boolean
  onToggle: () => void
  collapseLabel: string
  expandLabel: string
  /** Shown in the tooltip; omitted when the action has no shortcut. */
  shortcut?: ShortcutKeyComboDetails
  /** A tour points at it, so it stays shown without hover. */
  announcing?: boolean
  /** Marks the wrapper for tours and tests, e.g. `{ 'data-projects-collapse-toggle': '' }`. */
  toggleAttributes?: Record<`data-${string}`, string>
}): React.JSX.Element {
  const label = allCollapsed ? expandLabel : collapseLabel
  const Icon = allCollapsed ? ChevronsUpDown : ChevronsDownUp

  // Own provider so a tooltip open on a neighbor can't skip this delay; clicks are the common case.
  return (
    <TooltipProvider delayDuration={1000} skipDelayDuration={0}>
      <Tooltip>
        <span
          {...toggleAttributes}
          {...(announcing ? { [SIDEBAR_HEADER_FOLD_PIN_ATTRIBUTE]: '' } : {})}
          className={cn(
            // Why: the slot keeps its width at rest so revealing it on hover never shifts the title.
            'flex w-6 shrink-0 text-muted-foreground/80 transition-opacity duration-200 ease-out motion-reduce:transition-none can-hover:group-hover/sidebar-header:duration-300',
            SIDEBAR_HEADER_FOLD_REVEAL_CLASS
          )}
        >
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-xs"
              type="button"
              aria-label={label}
              onClick={onToggle}
            >
              <Icon className="size-2.5" />
            </Button>
          </TooltipTrigger>
        </span>
        <TooltipContent side="top" sideOffset={4}>
          <span className="flex items-center gap-2">
            {label}
            {shortcut ? <ShortcutKeyCombo {...shortcut} /> : null}
          </span>
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  )
}
