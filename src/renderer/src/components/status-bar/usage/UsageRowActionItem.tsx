import React, { useLayoutEffect, useRef } from 'react'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { returnFocusFromRemovedAction, type UsageRowActionKey } from './usage-row-focus-return'

/**
 * A roster row's action as its own menu item: next after its row in arrow order, activated only
 * through the menu's selection (Enter, Space, a click), and never by releasing a press that began
 * elsewhere. While pending or blocked it stays focusable but inert.
 */
export function UsageRowActionItem({
  actionKey,
  label,
  tooltip,
  icon,
  pending,
  blocked = false,
  onActivate
}: {
  actionKey: UsageRowActionKey
  label: string
  tooltip: string
  icon: React.ReactNode
  pending: boolean
  blocked?: boolean
  onActivate: () => void
}): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const node = ref.current
    return () => {
      if (node) {
        returnFocusFromRemovedAction(node)
      }
    }
  }, [])
  const inert = pending || blocked
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <DropdownMenuItem
          ref={ref}
          data-usage-row-action={actionKey}
          aria-label={label}
          // Why not Radix `disabled`: that drops a focused item from arrow order mid-action.
          aria-disabled={inert || undefined}
          variant="row-icon-action"
          className="shrink-0"
          // Why: Radix selects on a release that began elsewhere; only a real click may activate.
          onPointerUp={(event) => event.preventDefault()}
          onSelect={(event) => {
            event.preventDefault()
            if (!inert) {
              onActivate()
            }
          }}
        >
          {icon}
        </DropdownMenuItem>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={6}>
        {tooltip}
      </TooltipContent>
    </Tooltip>
  )
}
