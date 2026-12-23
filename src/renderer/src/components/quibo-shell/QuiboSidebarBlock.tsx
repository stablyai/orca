import type React from 'react'

/** A titled list in the sidebar, above or below its sections. */
export function QuiboSidebarBlock({
  testId,
  title,
  children
}: {
  testId: string
  title: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <section data-testid={testId} aria-label={title} className="flex flex-col gap-0.5">
      <h2 className="px-2.5 pb-1 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
        {title}
      </h2>
      {children}
    </section>
  )
}

export function QuiboSidebarRow({
  current = false,
  className = '',
  ...props
}: React.ComponentProps<'button'> & {
  /** What it opens is on screen. */
  current?: boolean
}): React.JSX.Element {
  return (
    <button
      type="button"
      aria-current={current || undefined}
      className={`flex w-full min-w-0 items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[13px] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring ${
        current
          ? 'bg-accent font-medium text-foreground'
          : 'text-muted-foreground hover:bg-accent hover:text-foreground'
      } ${className}`}
      {...props}
    />
  )
}

/** A list that is not all there: says so, and leads to the screen that says why. */
export function QuiboSidebarGap({
  label,
  warning = false,
  onOpen
}: {
  label: string
  warning?: boolean
  onOpen: () => void
}): React.JSX.Element {
  return (
    <QuiboSidebarRow
      onClick={onOpen}
      className={warning ? 'text-xs text-status-warning-text' : 'text-xs'}
    >
      <span className="min-w-0 flex-1">{label}</span>
    </QuiboSidebarRow>
  )
}
