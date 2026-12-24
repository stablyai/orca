import type { LucideIcon } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'

/** Callers supply the TooltipProvider, so grouped buttons can share one. */
export function EditorHeaderIconButton({
  label,
  tooltip = label,
  icon: Icon,
  onClick,
  disabled,
  pressed
}: {
  label: string
  /** Defaults to the label. */
  tooltip?: React.ReactNode
  icon: LucideIcon
  onClick: () => void
  disabled?: boolean
  /** Set for toggle buttons only. */
  pressed?: boolean
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          className={cn(
            'p-1 rounded hover:bg-accent text-muted-foreground hover:text-foreground transition-colors flex-shrink-0',
            disabled !== undefined &&
              'disabled:opacity-50 disabled:hover:bg-transparent disabled:hover:text-muted-foreground',
            pressed && !disabled && 'bg-accent text-foreground'
          )}
          onClick={onClick}
          aria-label={label}
          aria-pressed={pressed}
          disabled={disabled}
        >
          <Icon size={14} />
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={4}>
        {tooltip}
      </TooltipContent>
    </Tooltip>
  )
}
