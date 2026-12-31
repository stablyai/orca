import type { PluginPanelBadge as Badge } from '#shared/plugins/contributions/plugin-panel-badge'
import { cn } from '@/lib/class-names'

const DOT = {
  neutral: 'bg-muted-foreground',
  accent: 'bg-primary',
  success: 'bg-status-success',
  warning: 'bg-status-warning',
  danger: 'bg-destructive'
}
const COUNT = {
  neutral: 'bg-foreground text-background',
  accent: 'bg-primary text-primary-foreground',
  success: 'bg-status-success-background text-status-success border-status-success-border',
  warning: 'bg-status-warning-background text-status-warning-text border-status-warning-border',
  danger: 'bg-destructive text-destructive-foreground'
}

export function PluginPanelBadge({
  badge,
  className
}: {
  badge: Badge
  className?: string
}): React.JSX.Element {
  const { count, tone = 'neutral' } = badge
  return (
    <span
      aria-hidden="true"
      className={cn(
        'pointer-events-none shrink-0 rounded-full ring-1 ring-background',
        count
          ? [
              'inline-flex h-3.5 min-w-3.5 items-center justify-center border border-transparent px-0.5 text-3xs font-semibold leading-none tabular-nums',
              COUNT[tone]
            ]
          : ['size-[7px]', DOT[tone]],
        className
      )}
    >
      {count && (count > 99 ? '99+' : count)}
    </span>
  )
}
