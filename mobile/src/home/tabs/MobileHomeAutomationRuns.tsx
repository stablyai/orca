import { useCallback, useDeferredValue, useMemo, type ReactElement } from 'react'
import {
  ActivityIndicator,
  Animated as ScrollAnimated,
  Platform,
  StyleSheet,
  View,
  type ViewStyle
} from 'react-native'
import type { MobileAutomationRun } from '../../automations/automation-reply-schema'
import {
  AutomationRunsBar,
  AutomationRunsEmpty,
  matchingAutomationRuns,
  useAutomationRunFilters
} from '../../automations/AutomationRunList'
import type { useAutomationCatalog } from '../../automations/use-automation-catalog'
import { useAutomationRuns } from '../../automations/use-automation-runs'
import { useNow } from '../../hooks/use-now'
import { SettingsNote } from '../../settings/settings-screen-frame'
import { spacing } from '../../theme/mobile-theme'
import { useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { homeListStylesSheet } from '../home-list-styles'
import { MobileHomeAutomationRunRow } from './MobileHomeAutomationRows'
import { useBarHeightResetOnLeave } from './MobileHomeAutomationsList'
import type { MobileHomeTabTitleState } from './MobileHomeTabHeader'

/** Every run on the computer, newest first, with the page's search and filters; older runs load
 *  as the list nears its end. A run opens its own page. */
export function MobileHomeAutomationRuns(props: {
  active: boolean
  client: RpcClient | null
  catalog: ReturnType<typeof useAutomationCatalog>
  tabTitle: MobileHomeTabTitleState
  header: ReactElement
  width: false | ViewStyle
  /** Shown instead of an empty list while the desktop is away, so Runs never says it has none. */
  offline: ReactElement | null
  onOpen: (automationId: string, runId: string) => void
  onBarHeightChange: (height: number) => void
}) {
  const list = useThemedStyles(homeListStylesSheet)
  const colors = useMobileColors()
  const { catalog, onOpen, onBarHeightChange } = props
  const filters = useAutomationRunFilters(catalog.rows)
  const history = useAutomationRuns(
    props.client,
    filters.scope,
    catalog.revision,
    catalog.connected && props.active
  )
  const now = useNow(60_000, props.active)
  const query = useDeferredValue(filters.query)
  const runs = useMemo(
    () => matchingAutomationRuns(history.runs, query, filters.outcome),
    [history.runs, query, filters.outcome]
  )
  const { setBarHeight } = filters
  const onBarHeight = useCallback(
    (height: number) => {
      setBarHeight(height)
      onBarHeightChange(height)
    },
    [onBarHeightChange, setBarHeight]
  )
  const last = runs.length - 1
  const renderItem = useCallback(
    ({ item, index }: { item: MobileAutomationRun; index: number }) => (
      <View
        style={[
          list.virtualGroupCell,
          index === 0 && list.virtualGroupFirst,
          index === last && list.virtualGroupLast
        ]}
      >
        {index === 0 ? null : <View style={list.separator} />}
        <MobileHomeAutomationRunRow run={item} now={now} onOpen={onOpen} />
      </View>
    ),
    [last, list, now, onOpen]
  )
  const { cursor, loading, loadMore } = history
  return (
    <>
      <ScrollAnimated.FlatList
        {...props.tabTitle.scrollProps}
        data={runs}
        keyExtractor={runKey}
        renderItem={renderItem}
        ListHeaderComponent={
          <>
            {props.header}
            {history.error && runs.length > 0 ? (
              <View style={styles.inset}>
                <SettingsNote error>{history.error}</SettingsNote>
              </View>
            ) : null}
          </>
        }
        ListEmptyComponent={
          <View style={styles.inset}>
            {props.offline ?? (
              <AutomationRunsEmpty history={history} connected={catalog.connected} />
            )}
          </View>
        }
        ListFooterComponent={
          loading && runs.length > 0 ? (
            <ActivityIndicator style={styles.more} color={colors.textSecondary} />
          ) : undefined
        }
        onEndReached={cursor && catalog.connected && !loading ? loadMore : undefined}
        onEndReachedThreshold={0.5}
        initialNumToRender={12}
        maxToRenderPerBatch={10}
        windowSize={5}
        // Avoid Android blanking clipped subviews inside a display:none tab pane on re-show.
        removeClippedSubviews={false}
        contentContainerStyle={[{ paddingBottom: filters.barHeight + spacing.sm }, props.width]}
        keyboardShouldPersistTaps="handled"
        // RN Web dismisses on-drag for any scroll, including one caused by narrowing search.
        keyboardDismissMode={Platform.OS === 'web' ? 'none' : 'on-drag'}
        showsVerticalScrollIndicator={false}
      />
      {props.active ? (
        <HomeRunsBar filters={filters} rows={catalog.rows} onCoveredHeightChange={onBarHeight} />
      ) : null}
    </>
  )
}

const runKey = (run: MobileAutomationRun) => run.id

function HomeRunsBar(props: {
  filters: ReturnType<typeof useAutomationRunFilters>
  rows: Parameters<typeof useAutomationRunFilters>[0]
  onCoveredHeightChange: (height: number) => void
}) {
  useBarHeightResetOnLeave(props.onCoveredHeightChange)
  return (
    <AutomationRunsBar
      filters={props.filters}
      rows={props.rows}
      overTabs={{ onCoveredHeightChange: props.onCoveredHeightChange }}
    />
  )
}

const styles = StyleSheet.create({
  inset: { paddingHorizontal: spacing.lg },
  more: { marginTop: spacing.md }
})
