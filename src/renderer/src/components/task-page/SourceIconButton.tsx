import type React from 'react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'

/** One icon tab in the Tasks source bar (built-in providers and plugin sources). */
export function TaskPageSourceIconButton({
  label,
  active,
  disabled = false,
  dataTaskSource,
  onSelect,
  children
}: {
  label: string
  active: boolean
  disabled?: boolean
  dataTaskSource: string
  onSelect: () => void
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          disabled={disabled}
          onClick={onSelect}
          data-task-source={dataTaskSource}
          aria-label={label}
          aria-pressed={active}
          className={cn(
            'flex size-6 items-center justify-center rounded-sm transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
            active
              ? 'bg-muted text-foreground'
              : 'text-muted-foreground hover:bg-accent hover:text-foreground',
            disabled && 'cursor-not-allowed opacity-55'
          )}
        >
          {children}
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={6}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}
