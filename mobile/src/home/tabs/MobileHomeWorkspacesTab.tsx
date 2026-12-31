import { WifiOff } from 'lucide-react-native'
import { useCallback, useState } from 'react'
import { Text, View } from 'react-native'
import { MobileStateView } from '../../components/feedback/MobileStateView'
import { RefreshControl } from '../../components/list/RefreshControl'
import { NAV_BAR_BUTTON_SIZE, NAV_BAR_ICON_SIZE } from '../../components/nav-bar/NavBarButton'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useResponsiveLayout } from '../../layout/responsive-layout'
import { spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { formatTimeAgo } from '../../worktree/agent-lineage/agent-row-display'
import type { MobileHomeData } from '../use-mobile-home-data'
import { MobileHomeWorkspaces } from '../workspaces/MobileHomeWorkspaces'
import { shownComputers } from '../workspaces/use-home-workspace-sections'
import { useHomeWorkspaceSheets } from '../workspaces/use-home-workspace-sheets'
import { useHomeWorkspaceView } from '../workspaces/use-home-workspace-view'
import { MobileHomeTabHeader, useMobileHomeTabTitle } from './MobileHomeTabHeader'
import { useHomeTabSearch } from './use-home-tab-search'

/** Why every row is dimmed, as a computer's heading says it on Threads. */
function OfflineNote({ seenAt, now }: { seenAt: number; now: number }) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  return (
    <View style={styles.note}>
      <WifiOff size={13} color={colors.textMuted} />
      <Text style={styles.noteText} numberOfLines={1}>
        {now - seenAt < 60_000
          ? t('agents.sections.offlineSeenJustNow', 'Offline · seen just now')
          : t('agents.sections.offlineSeenAgo', 'Offline · seen {{ago}} ago', {
              ago: formatTimeAgo(seenAt, now, t)
            })}
      </Text>
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  // Ends at the page margin: the header pulls a trailing button's icon out to it.
  note: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    marginRight: (NAV_BAR_BUTTON_SIZE - NAV_BAR_ICON_SIZE) / 2
  },
  noteText: { ...type.footnote, color: colors.textMuted, fontVariant: ['tabular-nums'] }
}))

/** The Workspaces tab: every workspace on every paired computer. */
export function MobileHomeWorkspacesTab(props: {
  data: MobileHomeData
  /** The tab is showing; a hidden tab keeps its list but drops its bar. */
  active: boolean
  /** What the bar and keyboard cover, for Home's toasts. */
  onBarHeightChange: (height: number) => void
  /** Absent while no computer is connected to start one on. */
  onNewWorkspace?: () => void
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const { isWideLayout, contentMaxWidth } = useResponsiveLayout()
  const { data, onBarHeightChange } = props
  const workspaceView = useHomeWorkspaceView()
  const search = useHomeTabSearch()
  const [barHeight, setBarHeight] = useState(0)
  const [refreshing, setRefreshing] = useState(false)
  const { sheets, ...rowPresses } = useHomeWorkspaceSheets(data, props.active, barHeight)
  const tabTitle = useMobileHomeTabTitle()
  const onBarHeight = useCallback(
    (height: number) => {
      setBarHeight(height)
      onBarHeightChange(height)
    },
    [onBarHeightChange]
  )
  const { answering, silentSince } = data.answers
  const shown = shownComputers(data.sortedHosts, workspaceView.value.visibleComputerIds)
  // With some computer answering, each other one's rows say Offline themselves.
  const seenAt = shown.some(({ id }) => answering.has(id))
    ? 0
    : Math.max(
        0,
        ...shown.map(({ id }) => {
          const kept = data.keptWorkspaces[id]
          return kept?.rows?.length || kept?.wslWorkspaces?.length ? (silentSince[id] ?? 0) : 0
        })
      )
  const pullToRefresh = () => {
    setRefreshing(true)
    void data.refreshAgents().finally(() => setRefreshing(false))
  }
  return (
    <>
      <MobileHomeTabHeader
        title={t('homeSessions.segments.workspaces', 'Workspaces')}
        tabTitle={tabTitle}
        trailing={seenAt > 0 ? <OfflineNote seenAt={seenAt} now={data.agentList.now} /> : null}
      />
      {workspaceView.ready ? (
        <MobileHomeWorkspaces
          data={data}
          active={props.active}
          query={search.query}
          search={search.filterQuery}
          onQueryChange={search.onQueryChange}
          workspaceView={workspaceView}
          tabTitle={tabTitle}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={pullToRefresh}
              tintColor={colors.textSecondary}
              colors={[colors.textSecondary]}
            />
          }
          contentContainerStyle={[
            { paddingBottom: barHeight + spacing.sm },
            isWideLayout && { maxWidth: contentMaxWidth, width: '100%', alignSelf: 'center' }
          ]}
          onCoveredHeightChange={onBarHeight}
          onNewWorkspace={props.onNewWorkspace}
          rowPresses={rowPresses}
        />
      ) : (
        <MobileStateView loading title={t('homeWorkspaces.loading', 'Loading workspaces…')} />
      )}
      {sheets}
    </>
  )
}
