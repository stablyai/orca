import { memo, useContext, useMemo, useState } from 'react'
import { StyleSheet, Text, View } from 'react-native'
import { History, ListFilter } from 'lucide-react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { intlLocaleFor } from '../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../i18n/use-mobile-translation'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import type { Translate } from '../i18n/mobile-i18n'
import {
  automationRunEventSourceKey,
  sayAutomationRunEnglish
} from '../../../src/shared/automations/automation-run-row-words'
import { BottomDrawer } from '../components/bottom-drawer/BottomDrawer'
import { MobileLoadErrorState, MobileStateView } from '../components/feedback/MobileStateView'
import { ListGroup, ListRow, SectionHeader } from '../components/list/ListGroup'
import { BottomSearchBar } from '../components/nav-bar/BottomSearchBar'
import { SheetHeader } from '../components/nav-bar/SheetHeader'
import { SettingsEmptyRow, SettingsNote, SettingsSection } from '../settings/settings-screen-frame'
import { useNow } from '../hooks/use-now'
import { createMobileUsageLimitClock } from '../bots/core/mobile-usage-limit-copy'
import { PickedRowContext } from '../layout/list-beside'
import { spacing, type } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import type { MobileAutomationRow, MobileAutomationRun } from './automation-reply-schema'
import {
  automationRunScope,
  type AutomationRunObservation,
  type AutomationRunScope
} from './use-automation-runs'
import { foldSearchText } from '../../../src/shared/locale-lowercase-index'
import {
  includesComposedSearchText,
  toComposedSearchQuery
} from '../../../src/shared/quick-open/quick-open-path-search'
import { NewInSearchBarContext } from './AutomationList'
import { automationRunStatusLabel, runMatchesOutcome } from './automation-run-presentation'
import { mobileRunSessionText } from './run-session-copy'
import { automationRunPrecheckSkipText } from './automation-run-precheck-text'

// On an automation's page its name would repeat on every row, so the status leads there.
const AutomationRunRow = memo(function AutomationRunRow(props: {
  run: MobileAutomationRun
  time: string
  now: number
  intlLocale: string
  ownPage?: boolean
  onSelect: (run: MobileAutomationRun) => void
}) {
  const t = useMobileTranslation()
  const runStyles = useThemedStyles(runStylesSheet)
  const { run, time } = props
  const current = useContext(PickedRowContext) === run.id
  const status = automationRunStatusLabel(run.status, t)
  const trigger =
    run.trigger === 'manual'
      ? t('automations.mobile.runNow', 'Run now')
      : run.trigger === 'event'
        ? sayAutomationRunEnglish(automationRunEventSourceKey(run))
        : t('automations.mobile.scheduled', 'Scheduled')
  const session = mobileRunSessionText(run.session, props.now, t, props.intlLocale)
  const summary = props.ownPage ? trigger : `${status} · ${trigger}`
  const precheck = automationRunPrecheckSkipText(run, t)
  const label = t('automations.mobile.runSummary', '{{title}}, {{status}}, {{date}}', {
    title: run.title,
    status,
    date: time
  })
  return (
    <ListRow
      current={current}
      title={props.ownPage ? status : run.title}
      subtitle={session ? `${summary} · ${session}` : summary}
      subtitleLines={1}
      detail={
        precheck ? (
          <Text style={runStyles.precheck} numberOfLines={1}>
            {precheck}
          </Text>
        ) : undefined
      }
      value={time}
      navigates
      accessibilityLabel={[label, session, precheck].filter(Boolean).join(', ')}
      onPress={() => props.onSelect(run)}
    />
  )
})

function useAutomationRunRows(
  runs: readonly MobileAutomationRun[],
  live: boolean,
  onSelect: (run: MobileAutomationRun) => void,
  ownPage = false
) {
  const now = useNow(60_000, live)
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  return useMemo(() => {
    const formatTime = createMobileUsageLimitClock(now, intlLocale)
    return runs.map((run) => (
      <AutomationRunRow
        key={run.id}
        run={run}
        time={formatTime(run.startedAt ?? run.scheduledFor)}
        now={now}
        intlLocale={intlLocale}
        ownPage={ownPage}
        onSelect={onSelect}
      />
    ))
  }, [runs, now, intlLocale, onSelect, ownPage])
}

// Offline before the first read: these runs are unread, not none.
export const unreadRunsLine = (host: string, t: Translate) =>
  t('automations.mobile.runsWhenBack', 'Runs show when {{host}} is back', { host })

/** The detail's last three runs, as rows under its Recent runs header. */
export function AutomationRecentRuns(props: {
  history: AutomationRunObservation
  hostName: string
  connected: boolean
  /** False while a page covers it, so its clock stops. */
  live: boolean
  onSelect: (run: MobileAutomationRun) => void
}) {
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const { history } = props
  const recent = useMemo(() => history.runs.slice(0, 3), [history.runs])
  const rows = useAutomationRunRows(recent, props.live, props.onSelect, true)
  return (
    <>
      <SectionHeader title={t('automations.mobile.recentRuns', 'Recent runs')} />
      <ListGroup>
        {history.error ? (
          <ListRow
            title={t('automations.mobile.retryHistory', 'Retry history')}
            subtitle={history.error}
            subtitleColor={colors.statusRed}
            disabled={!props.connected}
            busy={history.loading}
            onPress={history.reload}
          />
        ) : null}
        {recent.length === 0 && !history.error ? (
          <SettingsEmptyRow>
            {history.loading
              ? t('automations.mobile.loadingRuns', 'Loading runs…')
              : history.loaded || props.connected
                ? t('automations.mobile.noRunsYet', 'No runs yet')
                : unreadRunsLine(props.hostName, t)}
          </SettingsEmptyRow>
        ) : null}
        {rows}
      </ListGroup>
    </>
  )
}

/** The Runs tab: the runs that match the bar's search and filters. */
export function AutomationRunsView(props: {
  query: string
  outcome: string
  history: AutomationRunObservation
  hostName: string
  connected: boolean
  /** False while a page covers it, so its clock stops. */
  live: boolean
  onSelect: (run: MobileAutomationRun) => void
}) {
  const t = useMobileTranslation()
  const { history, outcome } = props
  const query = foldSearchText(props.query.trim())
  const visible = useMemo(() => {
    const composed = toComposedSearchQuery(query)
    return history.runs.filter(
      (run) =>
        runMatchesOutcome(run, outcome) &&
        includesComposedSearchText(foldSearchText(run.title), composed)
    )
  }, [history.runs, outcome, query])
  const rows = useAutomationRunRows(visible, props.live, props.onSelect)
  const loadMore =
    history.cursor && props.connected
      ? {
          label: t('automations.mobile.loadMoreRuns', 'Load more runs'),
          onPress: history.loadMore
        }
      : null
  if (history.error && visible.length === 0) {
    return (
      <MobileLoadErrorState
        error={history.error}
        onRetry={props.connected && !history.loading ? history.reload : null}
      />
    )
  }
  if (history.loading && visible.length === 0) {
    return <MobileStateView loading title={t('automations.mobile.loadingRuns', 'Loading runs…')} />
  }
  if (!history.loaded && !props.connected) {
    return <MobileStateView icon={History} title={unreadRunsLine(props.hostName, t)} />
  }
  if (visible.length === 0) {
    return (
      <MobileStateView
        icon={History}
        title={
          history.runs.length > 0
            ? t('automations.mobile.noMatchingRuns', 'No matching runs')
            : t('automations.mobile.noRunsYet', 'No runs yet')
        }
        message={
          history.cursor
            ? t(
                'automations.mobile.noMatchingRunsInTheLoadedHistoryLoadMoreToContinue',
                'No matching runs in the loaded history. Load more to continue.'
              )
            : null
        }
        action={loadMore}
      />
    )
  }
  return (
    <>
      {history.error ? <SettingsNote error>{history.error}</SettingsNote> : null}
      <SettingsSection first>
        {rows}
        {history.cursor ? (
          <ListRow
            title={t('automations.mobile.loadMoreRuns', 'Load more runs')}
            accent
            disabled={!props.connected}
            busy={history.loading}
            onPress={history.loadMore}
          />
        ) : null}
      </SettingsSection>
    </>
  )
}

/** The Runs tab's search, outcome and automation, and how much of the screen its bar covers. */
export function useAutomationRunFilters(rows: readonly MobileAutomationRow[]) {
  const [scope, setScope] = useState<AutomationRunScope>(null)
  const [outcome, setOutcome] = useState('all')
  const [query, setQuery] = useState('')
  const [barHeight, setBarHeight] = useState(0)
  const selectAutomation = (id: string) => {
    const selected = rows.find((entry) => entry.automation.id === id)
    if (!id) {
      setScope(null)
    } else if (selected) {
      setScope(automationRunScope(selected))
    }
  }
  const automationName = rows.find(({ automation }) => automation.id === scope?.automationId)
    ?.automation.name
  return {
    scope,
    automationName,
    selectAutomation,
    outcome,
    setOutcome,
    query,
    setQuery,
    barHeight,
    setBarHeight
  }
}
type RunFilters = ReturnType<typeof useAutomationRunFilters>

/** The Runs tab's bar under the thumb: search by title beside the filter button, as on History. */
export function AutomationRunsBar(props: {
  filters: RunFilters
  rows: readonly MobileAutomationRow[]
}) {
  const t = useMobileTranslation()
  const insets = useSafeAreaInsets()
  const [open, setOpen] = useState(false)
  const { filters } = props
  const count = (filters.scope ? 1 : 0) + (filters.outcome === 'all' ? 0 : 1)
  return (
    <>
      <BottomSearchBar
        grouped
        value={filters.query}
        onChangeText={filters.setQuery}
        placeholder={t('automations.mobile.searchRuns', 'Search runs')}
        bottomInset={insets.bottom}
        aboveNavigationBar
        leading={{
          icon: ListFilter,
          accessibilityLabel:
            count === 0
              ? t('automations.mobile.filter', 'Filter')
              : t('automations.mobile.filterActive', 'Filter, {{count}} active', { count }),
          onPress: () => setOpen(true),
          badge: count
        }}
        onCoveredHeightChange={filters.setBarHeight}
        primary={useContext(NewInSearchBarContext)}
      />
      <AutomationRunsFilterSheet
        visible={open}
        onClose={() => setOpen(false)}
        rows={props.rows}
        filters={filters}
      />
    </>
  )
}

// History's filter sheet: rows apply as they're tapped, Done closes.
function AutomationRunsFilterSheet(props: {
  visible: boolean
  onClose: () => void
  rows: readonly MobileAutomationRow[]
  filters: RunFilters
}) {
  const { filters } = props
  const t = useMobileTranslation()
  const outcomes = [
    { value: 'all', label: t('automations.mobile.allOutcomes', 'All outcomes') },
    { value: 'active', label: t('automations.mobile.inProgress', 'In progress') },
    { value: 'completed', label: t('automations.mobile.completed', 'Completed') },
    { value: 'dispatch_failed', label: t('automations.mobile.couldNotStart', 'Could not start') },
    { value: 'skipped', label: t('automations.mobile.skipped', 'Skipped') }
  ]
  const automations = [
    { value: '', label: t('automations.mobile.allAutomations', 'All automations') },
    ...props.rows.map((entry) => ({ value: entry.automation.id, label: entry.automation.name }))
  ]
  return (
    <BottomDrawer visible={props.visible} onClose={props.onClose}>
      <View style={styles.header}>
        <SheetHeader
          title={t('automations.mobile.filter', 'Filter')}
          leading={{
            label: t('automations.mobile.reset', 'Reset'),
            symbol: 'reset',
            onPress: () => {
              filters.selectAutomation('')
              filters.setOutcome('all')
            },
            disabled: !filters.scope && filters.outcome === 'all'
          }}
          trailing={{
            label: t('automations.mobile.done', 'Done'),
            symbol: 'check',
            onPress: props.onClose
          }}
        />
      </View>
      <SectionHeader title={t('automations.mobile.outcome', 'Outcome')} first />
      <ListGroup>
        {outcomes.map((option) => (
          <ListRow
            key={option.value}
            title={option.label}
            selected={option.value === filters.outcome}
            onPress={() => filters.setOutcome(option.value)}
          />
        ))}
      </ListGroup>
      <SectionHeader title={t('automations.mobile.automation', 'Automation')} />
      <ListGroup>
        {automations.map((option) => (
          <ListRow
            key={option.value}
            title={option.label}
            selected={option.value === (filters.scope?.automationId ?? '')}
            onPress={() => filters.selectAutomation(option.value)}
          />
        ))}
      </ListGroup>
    </BottomDrawer>
  )
}

const styles = StyleSheet.create({ header: { marginBottom: spacing.xs } })

const runStylesSheet = themedStyleSheet((colors) => ({
  precheck: { ...type.rowSubtitle, color: colors.textSecondary }
}))
