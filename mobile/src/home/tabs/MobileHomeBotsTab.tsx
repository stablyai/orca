import { Bot, Plus, Users } from 'lucide-react-native'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ActivityIndicator, Animated as ScrollAnimated, View } from 'react-native'
import type { HostInstance } from 'react-native'
import { MobileBotsListEnd } from '../../bots/MobileBotsSectionHeader'
import {
  MobileOfflineBotHostsSheet,
  useOfflineBotHostsSheet
} from '../../bots/MobileOfflineBotHostsSheet'
import { pairedHostIdOfBotsKey } from '../../bots/host-bots-read'
import { ListGroup } from '../../components/list/ListGroup'
import { HostUpdateNotice } from '../../host-update-notice/HostUpdateNotice'
import { MobileNoMatchState } from '../../components/feedback/MobileStateView'
import { NavBarButton } from '../../components/nav-bar/NavBarButton'
import { PullDownMenu } from '../../components/nav-bar/PullDownMenu'
import type { ActionSheetAction } from '../../components/sheets/ActionSheetModal'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useResponsiveLayout } from '../../layout/responsive-layout'
import { layout, spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import type { HomeBotRow, HomeBotsUnavailable } from '../bots/home-bot-rows'
import { homeBotsNotice } from '../bots/home-bots-notice'
import { homeBotRowsByComputer, MobileHomeBotRows, spansComputers } from '../bots/MobileHomeBotRow'
import { homeListStylesSheet } from '../home-list-styles'
import { useHomeNewGroup } from '../bots/use-home-new-group'
import { MobileHomeSectionHeading } from '../MobileHomeSectionHeading'
import {
  MobileSharedAgentRequestRows,
  useSharedAgentRequests
} from '../bots/MobileSharedAgentRequestRows'
import type { MobileHomeData } from '../use-mobile-home-data'
import {
  DEFAULT_HOME_BOTS_FILTER,
  filterHomeBotRows,
  homeBotsFilterCount,
  MobileHomeBotsBottomBar
} from './MobileHomeBotsBottomBar'
import { MobileHomeTabEmpty } from './MobileHomeTabEmpty'
import {
  MobileHomeTabHeader,
  MobileHomeTabTitle,
  useMobileHomeTabTitle
} from './MobileHomeTabHeader'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'

/** Every bot on every paired computer and the servers they relay, needs-you first. */
export function MobileHomeBotsTab(props: {
  data: MobileHomeData
  bottomInset: number
  /** The tab is showing; a hidden tab keeps its list but drops its bar. */
  active: boolean
  /** What the bar and keyboard cover, for Home's toasts. */
  onBarHeightChange: (height: number) => void
  /** Absent when no connected computer takes a new bot. */
  onNewBot?: () => void
  onOpenBot: (row: HomeBotRow, paneKey?: string) => void
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const list = useThemedStyles(homeListStylesSheet)
  const t = useMobileTranslation()
  const { isWideLayout, contentMaxWidth } = useResponsiveLayout()
  const { data } = props
  const tabTitle = useMobileHomeTabTitle()
  const title = t('home.tabs.bots', 'Bots')
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState(DEFAULT_HOME_BOTS_FILTER)
  const [barHeight, setBarHeight] = useState(0)
  const [menuOpen, setMenuOpen] = useState(false)
  const offlineHosts = useOfflineBotHostsSheet()
  const newRef = useRef<HostInstance>(null)
  const { onBarHeightChange } = props
  const onBarHeight = useCallback(
    (height: number) => {
      setBarHeight(height)
      onBarHeightChange(height)
    },
    [onBarHeightChange]
  )
  const { allClients } = data
  const clientOf = useCallback(
    (hostId: string) => allClients.find((entry) => entry.hostId === hostId)?.client ?? null,
    [allClients]
  )
  const newGroup = useHomeNewGroup({
    hosts: data.sortedHosts,
    bots: data.bots,
    hostStates: data.hostStates,
    clientOf,
    router: data.router,
    active: props.active
  })
  const newActions: ActionSheetAction[] = [
    ...(props.onNewBot
      ? [
          {
            id: 'new-bot',
            label: t('bots.section.newBot', 'New bot'),
            icon: Bot,
            closeBeforePress: true,
            onPress: props.onNewBot
          }
        ]
      : []),
    ...(newGroup.available
      ? [
          {
            id: 'new-group',
            label: t('bots.groups.newGroup', 'New group'),
            icon: Users,
            closeBeforePress: true,
            onPress: newGroup.start
          }
        ]
      : [])
  ]
  // Home has no manual order, so Reorder… stays on the computer's page.
  const header = (
    <MobileHomeTabHeader
      title={title}
      tabTitle={tabTitle}
      trailing={
        newActions.length > 0 ? (
          <NavBarButton
            ref={newRef}
            icon={Plus}
            accessibilityLabel={
              newActions.length === 1 ? newActions[0].label : t('home.bots.new', 'New bot or group')
            }
            active={menuOpen}
            // With one choice, + opens it straight away instead of a one-row menu.
            onPress={newActions.length === 1 ? newActions[0].onPress : () => setMenuOpen(true)}
          />
        ) : undefined
      }
    />
  )
  const chrome = (
    <>
      <PullDownMenu
        visible={menuOpen}
        anchorRef={newRef}
        groups={[newActions]}
        onClose={() => setMenuOpen(false)}
      />
      {newGroup.sheets}
      <MobileOfflineBotHostsSheet hosts={offlineHosts.hosts} onClose={offlineHosts.close} />
    </>
  )
  const pageTitle = <MobileHomeTabTitle title={title} tabTitle={tabTitle} />
  const hostIds = useMemo(() => data.hostCatalog.map((host) => host.id), [data.hostCatalog])
  const requests = useSharedAgentRequests(hostIds)
  const listed = requests.length > 0
  const notice = useMemo(() => homeBotsNotice(data.bots, t, listed), [data.bots, t, listed])
  const { rows } = data.bots
  const listedRows = useWhileActive(rows, props.active)
  const shown = useMemo(
    () => filterHomeBotRows(listedRows, query, filter),
    [listedRows, query, filter]
  )
  const computers = useMemo(() => homeBotRowsByComputer(shown), [shown])
  // Grouping follows every listed bot, not the matches, so typing never swaps the rows' wrappers.
  const grouped = useMemo(() => spansComputers(listedRows), [listedRows])
  const searchable = props.active && rows.length > 0
  // Without its bar (no bots, or another tab), the tab covers nothing above the tab bar.
  useEffect(() => {
    if (!searchable) {
      onBarHeight(0)
    }
  }, [searchable, onBarHeight])
  if (!data.hostCatalogLoaded) {
    return (
      <>
        {header}
        {pageTitle}
      </>
    )
  }
  if (data.hostCatalog.length === 0) {
    return (
      <>
        {header}
        {pageTitle}
        <MobileHomeTabEmpty
          icon={Bot}
          title={t('home.bots.noBotsTitle', 'No bots yet')}
          message={t('home.bots.pairComputer', 'Pair a computer to see its bots here.')}
        />
      </>
    )
  }
  const narrowed = query.trim() !== '' || homeBotsFilterCount(filter) > 0
  const listStyle = [
    { paddingBottom: searchable ? barHeight + spacing.sm : props.bottomInset },
    isWideLayout && {
      maxWidth: contentMaxWidth,
      width: '100%' as const,
      alignSelf: 'center' as const
    }
  ]
  return (
    <>
      {header}
      {notice.kind === 'empty' ? (
        <>
          {pageTitle}
          <MobileHomeTabEmpty icon={Bot} title={notice.title} message={notice.message} />
        </>
      ) : notice.kind === 'update' && notice.entries.length === 1 && notice.entries[0] ? (
        <>
          {pageTitle}
          <HostUpdateNotice
            variant="screen"
            feature={t('home.bots.needsNewerOrca', 'Bots need a newer version.')}
            {...homeBotsUpdateTarget(notice.entries[0])}
            bottomInset={props.bottomInset}
          />
        </>
      ) : notice.kind === 'update' ? (
        <ScrollAnimated.ScrollView {...tabTitle.scrollProps} contentContainerStyle={listStyle}>
          {pageTitle}
          <View style={styles.content}>
            <HomeBotsUpdateRows entries={notice.entries} />
          </View>
        </ScrollAnimated.ScrollView>
      ) : (
        <ScrollAnimated.ScrollView
          {...tabTitle.scrollProps}
          contentContainerStyle={listStyle}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
        >
          {pageTitle}
          <View style={styles.content}>
            <MobileSharedAgentRequestRows requests={requests} />
            {shown.length === 0 && narrowed ? (
              <MobileNoMatchState
                onClear={() => {
                  setQuery('')
                  setFilter(DEFAULT_HOME_BOTS_FILTER)
                }}
                clearLabel={
                  homeBotsFilterCount(filter) > 0
                    ? t('home.bots.clearSearchAndFilters', 'Clear search and filters')
                    : undefined
                }
              />
            ) : grouped ? (
              computers.map((computer, index) => (
                <View key={computer.placeKey}>
                  <MobileHomeSectionHeading
                    title={computer.label}
                    count={computer.rows.length}
                    first={index === 0}
                  />
                  <View style={list.group}>
                    <MobileHomeBotRows rows={computer.rows} grouped onOpen={props.onOpenBot} />
                  </View>
                </View>
              ))
            ) : shown.length > 0 ? (
              <View style={[list.group, styles.onlyGroup]}>
                <MobileHomeBotRows rows={shown} grouped onOpen={props.onOpenBot} />
              </View>
            ) : null}
            {narrowed ? null : notice.kind === 'waiting' ? (
              <View style={styles.connecting}>
                <ActivityIndicator size="small" color={colors.textSecondary} />
              </View>
            ) : (
              <>
                {notice.lines.length > 0 ? (
                  <MobileBotsListEnd
                    lines={notice.lines}
                    underRows={rows.length > 0}
                    onManageHosts={offlineHosts.open}
                  />
                ) : null}
                {notice.updates.length > 0 ? <HomeBotsUpdateRows entries={notice.updates} /> : null}
              </>
            )}
          </View>
        </ScrollAnimated.ScrollView>
      )}
      {searchable ? (
        <MobileHomeBotsBottomBar
          query={query}
          onQueryChange={setQuery}
          filter={filter}
          onFilterChange={setFilter}
          onCoveredHeightChange={onBarHeight}
        />
      ) : null}
      {chrome}
    </>
  )
}

/** `value` while `active`; hidden, the last shown one, so a hidden tab's search and grouping stay idle. */
function useWhileActive<T>(value: T, active: boolean): T {
  const [kept, setKept] = useState(value)
  if (active && kept !== value) {
    setKept(value)
  }
  return active ? value : kept
}

/** The paired computer, with its Update; a server is named and its computer updates it. */
function homeBotsUpdateTarget(entry: HomeBotsUnavailable) {
  const hostId = pairedHostIdOfBotsKey(entry.key)
  return entry.desktopLabel === undefined && hostId
    ? { hostId, hostName: entry.label }
    : { serverName: entry.label }
}

function HomeBotsUpdateRows(props: { entries: readonly HomeBotsUnavailable[] }) {
  const t = useMobileTranslation()
  return (
    <ListGroup>
      {props.entries.map((entry) => (
        <HostUpdateNotice
          key={entry.key}
          variant="row"
          feature={t('home.bots.needsNewerOrca', 'Bots need a newer version.')}
          {...homeBotsUpdateTarget(entry)}
        />
      ))}
    </ListGroup>
  )
}

const stylesSheet = themedStyleSheet(() => ({
  // Grouped like the Feed's Bots section: inset groups on the grey page.
  content: { paddingHorizontal: layout.screenInset },
  onlyGroup: { marginTop: spacing.sm },
  connecting: { alignItems: 'center', paddingVertical: spacing.xl, marginTop: 32 }
}))
