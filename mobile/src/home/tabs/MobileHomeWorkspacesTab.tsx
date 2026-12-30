import { useCallback, useState, type ReactElement } from 'react'
import { Text } from 'react-native'
import { MobileStateView } from '../../components/feedback/MobileStateView'
import { RefreshControl } from '../../components/list/RefreshControl'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useResponsiveLayout } from '../../layout/responsive-layout'
import { layout, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import type { MobileHomeData } from '../use-mobile-home-data'
import { MobileHomeWorkspaces } from '../workspaces/MobileHomeWorkspaces'
import { useHomeWorkspaceSheets } from '../workspaces/use-home-workspace-sheets'
import { useHomeWorkspaceView } from '../workspaces/use-home-workspace-view'
import {
  HomeSettingsButton,
  MobileHomeTabHeader,
  useMobileHomeTabTitle
} from './MobileHomeTabHeader'
import { useHomeTabSearch } from './use-home-tab-search'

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
  const styles = useThemedStyles(stylesSheet)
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
  const pullToRefresh = () => {
    setRefreshing(true)
    void data.refreshAgents().finally(() => setRefreshing(false))
  }
  // A relayed server whose rows can't be sent in one reply lists none, so say why.
  const tooLarge = data.connectedHosts.flatMap(
    (host) => data.worktreeInfo[host.id]?.tooLargeHosts ?? []
  )
  const header = (filter: ReactElement | null) => (
    <>
      <MobileHomeTabHeader
        title={t('homeSessions.segments.workspaces', 'Workspaces')}
        tabTitle={tabTitle}
        trailing={
          <>
            {filter}
            <HomeSettingsButton />
          </>
        }
      />
      {tooLarge.map((server) => (
        <Text key={server.hostId} style={styles.note}>
          {t('components.hostCard.serverTooLarge', '{{name}}: too many workspaces to list', {
            name: server.label
          })}
        </Text>
      ))}
    </>
  )
  return (
    <>
      {workspaceView.ready ? (
        <MobileHomeWorkspaces
          data={data}
          header={header}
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
        <>
          {header(null)}
          <MobileStateView loading title={t('homeWorkspaces.loading', 'Loading workspaces…')} />
        </>
      )}
      {sheets}
    </>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  note: {
    ...type.rowSubtitle,
    color: colors.textMuted,
    paddingHorizontal: layout.screenInset,
    paddingBottom: spacing.sm
  }
}))
