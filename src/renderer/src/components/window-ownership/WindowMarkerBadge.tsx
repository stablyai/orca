import React from 'react'
import { AppWindow } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { formatWindowLabel } from '@/lib/workspace/ownership/window-label'
import { useWindowOwnershipIndex } from '@/lib/workspace/ownership/window-ownership-index'

/** Quiet pill naming the window that owns a popped-out item ("Window 2", "Main Window"). */
export const WindowMarkerBadge = React.memo(function WindowMarkerBadge({
  windowKey,
  className
}: {
  readonly windowKey: string
  readonly className?: string
}): React.JSX.Element {
  const t = useTranslate()
  const lookup = useWindowOwnershipIndex()
  const label = formatWindowLabel(windowKey, lookup.snapshot, t)

  return (
    <span
      data-window-marker-badge={windowKey}
      className={cn(
        'inline-flex h-[18px] shrink-0 items-center gap-1 whitespace-nowrap rounded border border-border/80 bg-background/50 px-1.5 text-3xs font-medium leading-none text-muted-foreground',
        className
      )}
    >
      <AppWindow className="size-2.5 shrink-0" aria-hidden="true" />
      <span>{label}</span>
    </span>
  )
})
