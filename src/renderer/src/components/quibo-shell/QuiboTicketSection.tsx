import type React from 'react'
import { uiDateTimeFormat } from '@/i18n/ui-intl-formatters'
import { useIntlLocale } from '@/i18n/use-translate'

const WHEN: Intl.DateTimeFormatOptions = { dateStyle: 'medium', timeStyle: 'short' }

/** One titled part of the ticket drawer. */
export function QuiboTicketSection({
  id,
  title,
  count = 0,
  children
}: {
  id: string
  title: string
  /** Shown after the title once there is something to count. */
  count?: number
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <section
      aria-label={title}
      data-ticket-section={id}
      className="flex flex-col gap-2 border-t border-border px-4 py-3 text-xs"
    >
      <h3 className="text-2xs font-semibold tracking-wider text-muted-foreground uppercase">
        {count > 0 ? `${title} (${count})` : title}
      </h3>
      {children}
    </section>
  )
}

/** One agent or pull request of the ticket. */
export function QuiboTicketCard({ children }: { children: React.ReactNode }): React.JSX.Element {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2 rounded-md border border-border bg-card px-2.5 py-2">
      {children}
    </div>
  )
}

/** A status in the Pipeline's words and colours, set as a pill. */
export function QuiboTicketPill({ children }: { children: React.ReactNode }): React.JSX.Element {
  return (
    <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-border px-1.5 py-0.5 text-2xs font-medium whitespace-nowrap [&_button]:text-2xs">
      {children}
    </span>
  )
}

export function QuiboTicketNote({ children }: { children: React.ReactNode }): React.JSX.Element {
  return <p className="break-words text-muted-foreground">{children}</p>
}

export function QuiboTicketTime({ at }: { at: string }): React.JSX.Element | null {
  const intlLocale = useIntlLocale()
  return Number.isNaN(Date.parse(at)) ? null : (
    <time dateTime={at} className="shrink-0 text-muted-foreground tabular-nums">
      {uiDateTimeFormat(WHEN, intlLocale).format(new Date(at))}
    </time>
  )
}
