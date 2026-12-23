import type React from 'react'
import { uiDateTimeFormat } from '@/i18n/ui-intl-formatters'
import { useIntlLocale } from '@/i18n/use-translate'

const WHEN: Intl.DateTimeFormatOptions = { dateStyle: 'medium', timeStyle: 'short' }

/** One titled part of the ticket drawer. */
export function QuiboTicketSection({
  id,
  title,
  children
}: {
  id: string
  title: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <section
      aria-label={title}
      data-ticket-section={id}
      className="flex flex-col gap-2 border-t border-border px-4 py-3 text-xs"
    >
      <h3 className="text-2xs font-semibold tracking-wider text-muted-foreground uppercase">
        {title}
      </h3>
      {children}
    </section>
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
