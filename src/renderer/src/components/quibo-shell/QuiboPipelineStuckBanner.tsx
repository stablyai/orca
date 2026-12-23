import type React from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { QuiboPipelineRow } from './quibo-pipeline-rows'
import { formatComputerName } from './QuiboTopBar'

const MAX_SHOWN = 3

/** The tickets that cannot go on without a person, and why. */
export function QuiboPipelineStuckBanner({
  rows,
  showComputer,
  onOpenTicket,
  onShowAll
}: {
  rows: readonly QuiboPipelineRow[]
  showComputer: boolean
  onOpenTicket: (row: QuiboPipelineRow, opener: HTMLElement) => void
  onShowAll: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  if (rows.length === 0) {
    return null
  }
  const title = t('quibo.shell.factory.stuck', '{{count}} stuck tickets', {
    count: rows.length,
    defaultValue_one: '{{count}} stuck ticket'
  })
  const hidden = rows.length - MAX_SHOWN
  return (
    <section
      aria-label={title}
      data-testid="quibo-pipeline-stuck"
      className="flex shrink-0 flex-col gap-1 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs"
    >
      <h2 className="font-medium text-destructive">{title}</h2>
      <ul className="flex flex-col gap-1">
        {rows.slice(0, MAX_SHOWN).map((row) => (
          <li key={row.key} className="flex min-w-0 items-center gap-2">
            <span className="shrink-0 font-mono text-muted-foreground">{row.card.id}</span>
            {showComputer && row.computerName ? (
              <span className="shrink-0 text-2xs text-muted-foreground">
                {formatComputerName(row.computerName)}
              </span>
            ) : null}
            <span className="min-w-0 flex-1 break-words">
              {row.card.reason ||
                t('quibo.shell.factory.stuckNoReason', 'The engine gave no reason.')}
            </span>
            <Button
              variant="outline"
              size="xs"
              aria-label={t('quibo.shell.factory.openStuck', 'Open {{ticket}}', {
                ticket: row.card.id
              })}
              onClick={(event) => onOpenTicket(row, event.currentTarget)}
            >
              {t('quibo.shell.factory.openTicket', 'Open ticket')}
            </Button>
          </li>
        ))}
      </ul>
      {hidden > 0 ? (
        <Button variant="ghost" size="xs" className="self-start" onClick={onShowAll}>
          {t('quibo.shell.factory.showAllStuck', 'Show all {{count}}', { count: rows.length })}
        </Button>
      ) : null}
    </section>
  )
}
