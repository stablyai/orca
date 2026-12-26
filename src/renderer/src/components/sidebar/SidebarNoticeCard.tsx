import React from 'react'
import type { LucideIcon } from 'lucide-react'

/**
 * A notice above the sidebar's project list. Text and button labels wrap at any sidebar width:
 * names, paths and translations have no length limit, and the shared Button keeps one line.
 */
export function SidebarNoticeCard({
  icon: Icon,
  label,
  testId,
  ref,
  children
}: {
  icon: LucideIcon
  label: string
  testId: string
  ref?: React.Ref<HTMLElement>
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <section
      ref={ref}
      tabIndex={ref ? -1 : undefined}
      aria-label={label}
      data-testid={testId}
      className="mx-2 mb-2 shrink-0 rounded-md border border-border bg-worktree-sidebar-accent/40 p-2.5 text-worktree-sidebar-foreground outline-none"
    >
      <div className="flex items-start gap-2">
        <Icon className="mt-px size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        <div className="min-w-0 flex-1 space-y-1.5 text-xs leading-snug wrap-anywhere [&_[data-slot=button]]:h-auto [&_[data-slot=button]]:min-h-6 [&_[data-slot=button]]:max-w-full [&_[data-slot=button]]:py-0.5 [&_[data-slot=button]]:whitespace-normal">
          {children}
        </div>
      </div>
    </section>
  )
}
