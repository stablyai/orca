import { useMemo, useState } from 'react'
import { Text, View } from 'react-native'
import { ListGroup, ListRow, SectionHeader } from '../components/list/ListGroup'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { spacing, typography } from '../theme/mobile-theme'
import type {
  FleetHistory,
  FleetHistoryWork
} from '../../../src/shared/orchestration/fleet-dashboard/fleet-history-contract'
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
} from '../../../src/shared/orchestration/fleet-dashboard/fleet-history-summary'

const FIRST_ROWS = 5
const MORE_ROWS = 10

type Group = { key: string; title: string; scope: FleetHistoryScope }

/** This coordinator, each host that ran work, and each pool, in that order. */
function historyGroups(history: FleetHistory, selfName: string, pools: readonly string[]): Group[] {
  const hosts = new Map<string, string>()
  for (const work of history.work) {
    const { environmentId, name, pool } = work.place
    if (environmentId !== 'local' && pool === null && !hosts.has(environmentId)) {
      hosts.set(environmentId, name ?? environmentId)
    }
  }
  const poolNames = [
    ...new Set([
      ...pools,
      ...history.work.flatMap((w) => w.place.pool ?? []),
      ...history.pods.map((p) => p.pool)
    ])
  ]
  return [
    { key: 'local', title: selfName, scope: { kind: 'host', environmentId: 'local' } },
    ...[...hosts].map(([environmentId, title]) => ({
      key: `host:${environmentId}`,
      title,
      scope: { kind: 'host' as const, environmentId }
    })),
    ...poolNames.map((pool) => ({
      key: `pool:${pool}`,
      title: pool,
      scope: { kind: 'pool' as const, pool }
    }))
  ]
}

/** The History tab: per host and per pool, today's totals, the last day's strip, finished work and pods. */
export function MobileFleetHistory({
  history,
  hours,
  selfName,
  pools,
  locale,
  onOpen,
  onShowWeek
}: {
  history: FleetHistory | null
  hours: number
  /** This coordinator's own name. */
  selfName: string
  pools: readonly string[]
  locale: string
  onOpen: (work: FleetHistoryWork) => void
  onShowWeek: () => void
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  if (!history) {
    return <Text style={styles.empty}>{t('fleet.page.loading', 'Reading the fleet…')}</Text>
  }
  const nowMs = Date.parse(history.at)
  return (
    <>
      {historyGroups(history, selfName, pools).map((group, index) => (
        <MobileHistoryGroup
          key={group.key}
          group={group}
          first={index === 0}
          history={history}
          nowMs={nowMs}
          week={hours > 24}
          locale={locale}
          onOpen={onOpen}
          onShowWeek={onShowWeek}
        />
      ))}
    </>
  )
}

function useTimeText(locale: string, nowMs: number): (iso: string | null) => string {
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

function MobileHistoryGroup({
  group,
  first,
  history,
  nowMs,
  week,
  locale,
  onOpen,
  onShowWeek
}: {
  group: Group
  first: boolean
  history: FleetHistory
  nowMs: number
  week: boolean
  locale: string
  onOpen: (work: FleetHistoryWork) => void
  onShowWeek: () => void
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const [shown, setShown] = useState(FIRST_ROWS)
  const timeText = useTimeText(locale, nowMs)
  const work = fleetHistoryWorkIn(history, group.scope)
  const pods = group.scope.kind === 'pool' ? fleetHistoryPodsIn(history, group.scope.pool) : []
  const summary = fleetHistorySummary(work, nowMs)
  const na = t('fleet.notAvailable', 'not available')
  const more = work.length > shown || pods.length > shown
  return (
    <View>
      <SectionHeader
        first={first}
        title={
          group.scope.kind === 'pool'
            ? t('fleet.pool.title', 'Pool {{name}}', { name: group.title })
            : group.title
        }
      />
      <ListGroup>
        <ListRow
          title={fleetSummaryText(t, summary)}
          detail={
            <MobileActivityStrip hourly={summary.hourly} failedHourly={summary.failedHourly} />
          }
        />
        {work.length === 0 && pods.length === 0 ? (
          <ListRow
            title={
              week
                ? t('fleet.history.emptyWeek', 'Nothing finished here in the last 7 days.')
                : t('fleet.history.empty', 'Nothing finished here in the last 24 hours.')
            }
            wrapTitle
          />
        ) : null}
        {work.slice(0, shown).map((item) => (
          <ListRow
            key={item.dispatchId}
            title={item.title ?? item.dispatchId}
            subtitle={[
              timeText(item.startedAt),
              item.agent ?? na,
              fleetPlaceText(t, item, null),
              fleetWorkDurationText(t, item)
            ].join(' · ')}
            value={fleetOutcomeLabel(t, item.outcome)}
            valueColor={item.outcome === 'failed' ? colors.statusRed : undefined}
            navigates={item.openable}
            onPress={item.openable ? () => onOpen(item) : undefined}
          />
        ))}
        {pods.slice(0, shown).map((pod) => (
          <ListRow
            key={`pod:${pod.id}`}
            title={fleetPodChangeText(t, pod)}
            subtitle={[timeText(pod.at), pod.reason].filter(Boolean).join(' · ')}
          />
        ))}
        {more ? (
          <ListRow
            title={t('fleet.history.showMore', 'Show more')}
            accent
            onPress={() => setShown((n) => n + MORE_ROWS)}
          />
        ) : !week ? (
          <ListRow
            title={t('fleet.history.showWeek', 'Show the last 7 days')}
            accent
            onPress={onShowWeek}
          />
        ) : null}
      </ListGroup>
    </View>
  )
}

/** Busy minutes per hour; an hour in which a job failed shows a red bar, at least a sliver high. */
function MobileActivityStrip({
  hourly,
  failedHourly
}: {
  hourly: number[]
  failedHourly: boolean[]
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const peak = Math.max(60, ...hourly)
  const bars = hourly.map((minutes, hour) => ({
    id: `hour-${hour}`,
    minutes,
    failed: failedHourly[hour] === true
  }))
  return (
    <View
      style={styles.strip}
      accessible
      accessibilityLabel={t('fleet.history.strip', 'Busy time per hour over the last 24 hours')}
    >
      {bars.map(({ id, minutes, failed }) => (
        <View key={id} style={styles.track}>
          {minutes > 0 || failed ? (
            <View
              style={[
                styles.bar,
                failed ? styles.failedBar : null,
                { height: `${Math.max(12, (minutes / peak) * 100)}%` }
              ]}
            />
          ) : null}
        </View>
      ))}
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  empty: { color: colors.textSecondary, fontSize: typography.bodySize, padding: spacing.lg },
  strip: {
    flexDirection: 'row' as const,
    alignItems: 'flex-end' as const,
    gap: 1,
    height: 16,
    marginTop: spacing.xs
  },
  track: {
    flex: 1,
    height: '100%' as const,
    justifyContent: 'flex-end' as const,
    backgroundColor: colors.translucentFill,
    borderRadius: 1
  },
  bar: { width: '100%' as const, backgroundColor: colors.textSecondary, borderRadius: 1 },
  failedBar: { backgroundColor: colors.statusRed }
}))
