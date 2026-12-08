import { useTranslate, useIntlLocale } from '@/i18n/use-translate'
import type { FleetEvent } from '../../../../shared/orchestration/fleet-dashboard/fleet-dashboard-contract'
import { fleetEventText } from '../../../../shared/orchestration/fleet-dashboard/fleet-dashboard-text'

/** The coordinator's recent fleet history, newest first. */
export function FleetEventList({ events }: { events: FleetEvent[] }): React.JSX.Element {
  const t = useTranslate()
  const locale = useIntlLocale()
  const time = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' })
  if (events.length === 0) {
    return (
      <p className="py-6 text-sm text-muted-foreground">
        {t('fleet.events.empty', 'Nothing has happened in the fleet yet.')}
      </p>
    )
  }
  return (
    <ol className="divide-y divide-border">
      {events.map((event) => (
        <li key={event.id} className="flex gap-3 py-1.5 text-sm">
          <time
            className="shrink-0 whitespace-nowrap tabular-nums text-muted-foreground"
            dateTime={event.at}
          >
            {time.format(new Date(event.at))}
          </time>
          <span className="min-w-0">{fleetEventText(t, event)}</span>
        </li>
      ))}
    </ol>
  )
}
