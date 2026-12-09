import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'

/** Compact "Default" badge for a permission that follows Settings → Agents, with an optional tooltip. */
export function PermissionDefaultBadge({
  label,
  tooltip,
  size = 'sm',
  disabled,
  onClick
}: {
  label: string
  tooltip?: string
  size?: 'sm' | 'md'
  disabled?: boolean
  onClick?: () => void
}): React.JSX.Element {
  const baseClass =
    size === 'md'
      ? 'inline-flex h-5 shrink-0 items-center rounded border border-input px-1.5 text-[11px] font-medium leading-4 text-muted-foreground'
      : 'inline-flex h-4 shrink-0 items-center rounded border border-input px-[5px] text-[10.5px] font-medium leading-4 text-muted-foreground'
  const badge = onClick ? (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      aria-description={tooltip}
      className={cn(
        baseClass,
        'transition-colors hover:border-foreground/30 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none'
      )}
    >
      {label}
    </button>
  ) : (
    <span aria-description={tooltip} className={baseClass}>
      {label}
    </span>
  )
  if (!tooltip) {
    return badge
  }
  return (
    <Tooltip>
      <TooltipTrigger asChild>{badge}</TooltipTrigger>
      <TooltipContent side="top" className="max-w-[260px]">
        {tooltip}
      </TooltipContent>
    </Tooltip>
  )
}
