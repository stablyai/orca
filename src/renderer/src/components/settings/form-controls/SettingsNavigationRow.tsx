import type React from 'react'
import { ChevronRight } from 'lucide-react'
import { cn } from '@/lib/class-names'

export function SettingsNavigationRow({
  icon,
  title,
  description,
  value,
  onClick
}: {
  icon?: React.ReactNode
  title: string
  description?: string
  value?: string
  onClick: () => void
}): React.JSX.Element {
  const hasDetails = Boolean(description || value)
  return (
    <button
      type="button"
      data-settings-row=""
      data-settings-row-hover=""
      onClick={onClick}
      // The ::after bleeds over the card's px-5 inset as the hit area, fill and focus ring, so the
      // edges stay clickable, the card's rounded clip shapes them, and the divider stays inset.
      className="relative isolate flex w-full items-center gap-3.5 py-3 text-left outline-none after:absolute after:-inset-x-5 after:-top-px after:bottom-0 after:-z-10 hover:after:bg-foreground/5 focus-visible:after:rounded-md focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring"
    >
      {icon ? (
        <span
          className={cn(
            'flex size-8 shrink-0 items-center justify-center rounded-lg border border-border/60 bg-muted/40 text-muted-foreground',
            hasDetails && '[[data-parent-narrow]_&]:self-start'
          )}
        >
          {icon}
        </span>
      ) : null}
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium text-foreground">{title}</span>
        {description ? (
          <span className="mt-0.5 block text-settings-detail text-muted-foreground">
            {description}
          </span>
        ) : null}
        {value ? (
          <span
            className="mt-0.5 hidden truncate text-settings-detail text-muted-foreground [[data-parent-narrow]_&]:block"
            title={value}
          >
            {value}
          </span>
        ) : null}
      </span>
      <span
        className={cn(
          'flex min-w-0 max-w-[45%] items-center gap-2 text-settings-detail text-muted-foreground',
          hasDetails && '[[data-parent-narrow]_&]:self-start [[data-parent-narrow]_&]:pt-0.5'
        )}
      >
        {value ? (
          <span className="truncate [[data-parent-narrow]_&]:hidden" title={value}>
            {value}
          </span>
        ) : null}
        <ChevronRight className="size-4 shrink-0" />
      </span>
    </button>
  )
}
