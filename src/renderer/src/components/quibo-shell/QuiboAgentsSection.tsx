import type React from 'react'

/** One titled list of the Agents screen. */
export function QuiboAgentsSection({
  testId,
  title,
  count,
  action,
  children
}: {
  testId: string
  title: string
  count?: React.ReactNode
  action?: React.ReactNode
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <section data-testid={testId} aria-label={title} className="flex min-w-0 flex-col gap-2">
      <div className="flex min-h-7 flex-wrap items-center gap-2">
        <h2 className="text-sm font-semibold">{title}</h2>
        {count ? <span className="text-xs text-muted-foreground tabular-nums">{count}</span> : null}
        {action ? <div className="ml-auto flex items-center gap-2">{action}</div> : null}
      </div>
      {children}
    </section>
  )
}

/** Says why a list is empty or incomplete. */
export function QuiboAgentsNote({
  children,
  warning = false
}: {
  children: React.ReactNode
  warning?: boolean
}): React.JSX.Element {
  return (
    <div
      role={warning ? 'status' : undefined}
      className={`rounded-lg border px-3.5 py-3 text-[13px] ${
        warning
          ? 'border-status-warning-border bg-status-warning-background text-status-warning-text'
          : 'border-border bg-card text-muted-foreground'
      }`}
    >
      {children}
    </div>
  )
}
