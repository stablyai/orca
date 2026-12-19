import { useMemo, useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import type {
  FleetHistoryPod,
  FleetHistoryWork
} from '../../../../shared/orchestration/fleet-dashboard/fleet-history-contract'
import {
  fleetHistoryPodsIn,
  fleetHistorySummary,
  fleetHistoryWorkIn,
  fleetOutcomeLabel,
  fleetPlaceText,
  fleetPodChangeText,
  fleetSummaryText,
  fleetWorkDurationText,
  type FleetHistoryScope
} from '../../../../shared/orchestration/fleet-dashboard/fleet-history-summary'
import { FleetActivityStrip } from './FleetActivityStrip'
import { useFleetHistoryView, type FleetHistoryView } from './fleet-history-context'

const FIRST_ROWS = 5
const MORE_ROWS = 10

const OUTCOME_VARIANT = {
  done: 'compactSubtle',
  failed: 'destructive',
  stopped: 'compactMuted',
  moved: 'compactMuted'
} as const

function useTimeText(nowMs: number): (iso: string | null) => string {
  const locale = useIntlLocale()
  return useMemo(() => {
    const time = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' })
    const dated = new Intl.DateTimeFormat(locale, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    })
    const today = new Date(nowMs).toDateString()
    return (iso) => {
      if (!iso) {
        return ''
      }
      const at = new Date(iso)
      return at.toDateString() === today ? time.format(at) : dated.format(at)
    }
  }, [locale, nowMs])
}

/** A host's or pool's finished work of the last day (or week), with today's totals and pod changes. */
export function FleetHistorySection({
  scope
}: {
  scope: FleetHistoryScope
}): React.JSX.Element | null {
  const view = useFleetHistoryView()
  if (!view?.history) {
    return null
  }
  return <FleetHistoryBody view={view} scope={scope} />
}

function FleetHistoryBody({
  view,
  scope
}: {
  view: FleetHistoryView
  scope: FleetHistoryScope
}): React.JSX.Element {
  const t = useTranslate()
  const [shown, setShown] = useState(FIRST_ROWS)
  const work = fleetHistoryWorkIn(view.history, scope)
  const pods = scope.kind === 'pool' ? fleetHistoryPodsIn(view.history, scope.pool) : []
  const summary = fleetHistorySummary(work, view.nowMs)
  const timeText = useTimeText(view.nowMs)
  const more = work.length > shown || pods.length > shown
  const week = view.hours > 24
  return (
    <div className="mt-3 space-y-1.5 border-t border-border pt-2 text-xs" data-fleet-history>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="font-medium text-muted-foreground">
          {t('fleet.history.title', 'History')}
        </span>
        <span className="tabular-nums text-muted-foreground">{fleetSummaryText(t, summary)}</span>
      </div>
      <FleetActivityStrip hourly={summary.hourly} failedHourly={summary.failedHourly} />
      {work.length === 0 && pods.length === 0 ? (
        <p className="text-muted-foreground">
          {week
            ? t('fleet.history.emptyWeek', 'Nothing finished here in the last 7 days.')
            : t('fleet.history.empty', 'Nothing finished here in the last 24 hours.')}
        </p>
      ) : null}
      {work.length > 0 ? (
        <ul className="space-y-1">
          {work.slice(0, shown).map((item) => (
            <FleetHistoryRow key={item.dispatchId} work={item} view={view} timeText={timeText} />
          ))}
        </ul>
      ) : null}
      {pods.length > 0 ? (
        <>
          <p className="pt-1 font-medium text-muted-foreground">
            {t('fleet.history.pods', 'Pods')}
          </p>
          <ul className="space-y-0.5">
            {pods.slice(0, shown).map((pod) => (
              <FleetPodRow key={pod.id} pod={pod} timeText={timeText} />
            ))}
          </ul>
        </>
      ) : null}
      {more ? (
        <Button variant="ghost" size="xs" onClick={() => setShown((n) => n + MORE_ROWS)}>
          {t('fleet.history.showMore', 'Show more')}
        </Button>
      ) : !week ? (
        <Button variant="ghost" size="xs" onClick={view.showWeek}>
          {t('fleet.history.showWeek', 'Show the last 7 days')}
        </Button>
      ) : null}
    </div>
  )
}

function FleetHistoryRow({
  work,
  view,
  timeText
}: {
  work: FleetHistoryWork
  view: FleetHistoryView
  timeText: (iso: string | null) => string
}): React.JSX.Element {
  const t = useTranslate()
  const na = t('fleet.notAvailable', 'not available')
  return (
    <li className="flex items-center gap-2" data-fleet-history-work={work.dispatchId}>
      <time
        className="w-20 shrink-0 tabular-nums text-muted-foreground"
        dateTime={work.startedAt ?? ''}
      >
        {timeText(work.startedAt)}
      </time>
      <span className="min-w-0 flex-1 truncate">
        {work.title ?? work.dispatchId}
        <span className="text-muted-foreground">
          {' · '}
          {work.agent ?? na}
          {' · '}
          {fleetPlaceText(t, work, view.selfName)}
          {' · '}
          {fleetWorkDurationText(t, work)}
        </span>
      </span>
      <Badge variant={OUTCOME_VARIANT[work.outcome]} className="shrink-0">
        {fleetOutcomeLabel(t, work.outcome)}
      </Badge>
      {work.openable ? (
        <Button variant="ghost" size="xs" onClick={() => view.open(work)}>
          {t('fleet.action.open', 'Open')}
        </Button>
      ) : null}
    </li>
  )
}

function FleetPodRow({
  pod,
  timeText
}: {
  pod: FleetHistoryPod
  timeText: (iso: string | null) => string
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <li className="flex items-center gap-2 text-muted-foreground">
      <time className="w-20 shrink-0 tabular-nums" dateTime={pod.at}>
        {timeText(pod.at)}
      </time>
      <span className="min-w-0 flex-1 truncate">
        <span className="text-foreground">{fleetPodChangeText(t, pod)}</span>
        {pod.reason ? ` · ${pod.reason}` : ''}
      </span>
    </li>
  )
}
