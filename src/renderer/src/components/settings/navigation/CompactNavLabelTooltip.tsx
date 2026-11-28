import { useRef, useState, type ReactElement } from 'react'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../ui/tooltip'
import { skipTooltipOnShellFocus } from '../page/settings-shell-focus-guard'

/**
 * In the compact drawer a nav label can ellipsize; show its full name on hover and keyboard focus,
 * but only when it is actually truncated. Wide rows never open it.
 */
export function CompactNavLabelTooltip({
  enabled,
  label,
  children
}: {
  enabled: boolean
  label: string
  children: ReactElement
}): ReactElement {
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  // Always the same tree, so crossing the compact boundary never remounts (or blurs) a nav row.
  return (
    <Tooltip
      open={enabled && open}
      onOpenChange={(next) => {
        const labelElement = triggerRef.current?.querySelector<HTMLElement>('[data-nav-label]')
        setOpen(
          next && labelElement !== null && labelElement !== undefined
            ? labelElement.scrollWidth > labelElement.clientWidth
            : false
        )
      }}
    >
      <TooltipTrigger asChild ref={triggerRef} onFocus={skipTooltipOnShellFocus}>
        {children}
      </TooltipTrigger>
      <TooltipContent side="right">{label}</TooltipContent>
    </Tooltip>
  )
}
