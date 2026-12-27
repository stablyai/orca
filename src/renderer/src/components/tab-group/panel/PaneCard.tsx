import type React from 'react'
import { cn } from '@/lib/class-names'

export type PaneCardProps = {
  /** Highlights the card border while its owning group is focused (suppressed under [data-unfocused-split-group]). */
  active?: boolean
  /** Use 'clip' when content (like a browser webview or squeezed toolbar) must clip without creating a scroll container. */
  clip?: 'hidden' | 'clip'
  /** Outer slot classes (`.pane-card-slot`); the card fills it. */
  className?: string
  /** Inner bordered card classes (`.pane-card`), e.g. surface background. */
  surfaceClassName?: string
  cardRef?: React.Ref<HTMLDivElement>
  cardProps?: React.HTMLAttributes<HTMLDivElement>
  children: React.ReactNode
} & Omit<React.HTMLAttributes<HTMLDivElement>, 'children' | 'className'>

/** Shared rounded pane card: same radius, hairline border, flush edges, and focus highlight terminals use. */
export function PaneCard({
  active = true,
  clip = 'hidden',
  className,
  surfaceClassName,
  cardRef,
  cardProps,
  children,
  ...slotProps
}: PaneCardProps): React.JSX.Element {
  return (
    <div
      className={cn('pane-card-slot flex min-h-0 min-w-0 flex-1 flex-col', className)}
      {...slotProps}
    >
      <div
        ref={cardRef}
        data-pane-card=""
        data-active-pane={active ? '' : undefined}
        {...cardProps}
        className={cn(
          'pane-card relative flex min-h-0 min-w-0 flex-1 flex-col',
          clip === 'clip' ? 'overflow-clip' : 'overflow-hidden',
          surfaceClassName,
          cardProps?.className
        )}
      >
        {children}
      </div>
    </div>
  )
}
