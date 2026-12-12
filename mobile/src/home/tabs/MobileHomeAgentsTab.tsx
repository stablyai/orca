import { CheckCheck, Ellipsis, SquareTerminal, Trash2, WifiOff } from 'lucide-react-native'
import {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from 'react'
import {
  Animated as ScrollAnimated,
  Platform,
  RefreshControl,
  View,
  type HostInstance
} from 'react-native'
import {
  agentListRowsIn,
  buildAgentList,
  DEFAULT_AGENT_LIST_VIEW,
  type AgentListSection
} from '../../agents/agent-list-model'
import { flattenAgentListItems, type AgentListFlatItem } from '../../agents/agent-list-flat-items'
import { loadAgentListView, saveAgentListView } from '../../agents/agent-list-preferences'
import type { AgentListRowHandlers } from '../../agents/MobileAgentListRows'
import { MobileAgentFlatRowItem } from '../../agents/MobileAgentListGroupCell'
import {
  AgentRowVisibilityContext,
  useAgentListViewability
} from '../../agents/presentation/agent-spinner-visibility'
import type { ActionSheetAction } from '../../components/sheets/ActionSheetModal'
import { MobileStateView } from '../../components/feedback/MobileStateView'
import { NavBarButton } from '../../components/nav-bar/NavBarButton'
import { hostPickerOptions } from '../../host-catalog/selection/use-connected-host-picker'
import { PullDownMenu } from '../../components/nav-bar/PullDownMenu'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { recomputeOn } from '../../hooks/recompute-on'
import { useResponsiveLayout } from '../../layout/responsive-layout'
import { useSerializedStoredState } from '../../storage/use-serialized-stored-state'
import { spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColorScheme, useMobileColors } from '../../theme/use-mobile-color-scheme'
import type { HostProfile } from '../../host-catalog/host-profile'
import { useHostDisplay } from '../../host-descriptors/use-host-display'
import { formatTimeAgo } from '../../worktree/agent-lineage/agent-row-display'
import {
  isDisclosureOpen,
  toggleDisclosure
} from '../../worktree/agent-lineage/agent-child-disclosure'
import { homeListStylesSheet } from '../home-list-styles'
import { MobileHomeSectionHeading } from '../MobileHomeSectionHeading'
import type { MobileHomeData } from '../use-mobile-home-data'
import { MobileHomeAgentsBottomBar } from './MobileHomeAgentsBottomBar'
import { MobileHomeTabEmpty } from './MobileHomeTabEmpty'
import { useHomeTabComputer } from './MobileHomeTabComputer'
import {
  MobileHomeTabHeader,
  MobileHomeTabTitle,
  useMobileHomeTabTitle
} from './MobileHomeTabHeader'

/** Every agent on every paired computer, grouped the way the user picked. */
export function MobileHomeAgentsTab(props: {
  data: MobileHomeData
  handlers: AgentListRowHandlers
  /** The tab is showing; a hidden tab keeps its list but drops its bar. */
  active: boolean
  /** What the bar and keyboard cover, for Home's toasts. */
  onBarHeightChange: (height: number) => void
  /** Absent while no computer is connected to start one on. */
  onNewWorkspace?: () => void
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const colorScheme = useMobileColorScheme()
  const styles = useThemedStyles(stylesSheet)
  const { isWideLayout, contentMaxWidth } = useResponsiveLayout()
  const { data, handlers } = props
  const hosts = data.sortedHosts
  const stored = useSerializedStoredState(
    DEFAULT_AGENT_LIST_VIEW,
    loadAgentListView,
    saveAgentListView
  )
  const { refresh } = stored
  useEffect(() => refresh(), [refresh])
  const view = stored.value
  const [query, setQuery] = useState('')
  const deferredQuery = useDeferredValue(query)
  const [pickedHost, setPickedHost] = useState<string | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [barHeight, setBarHeight] = useState(0)
  const [refreshing, setRefreshing] = useState(false)
  const [disclosureRevision, setDisclosureRevision] = useState(0)
  // Re-read module-scoped disclosures toggled on Feed before switching back here.
  useEffect(() => {
    if (props.active) {
      setDisclosureRevision((revision) => revision + 1)
    }
  }, [props.active])
  const viewability = useAgentListViewability(Platform.OS !== 'web')
  const moreRef = useRef<HostInstance>(null)
  const { onBarHeightChange } = props
  const onBarHeight = useCallback(
    (height: number) => {
      setBarHeight(height)
      onBarHeightChange(height)
    },
    [onBarHeightChange]
  )
  const toggleDisclosureKey = useCallback((key: string) => {
    toggleDisclosure(key)
    setDisclosureRevision((revision) => revision + 1)
  }, [])
  // An unpaired computer's filter falls back to every computer.
  const hostFilter = hosts.some((host) => host.id === pickedHost) ? pickedHost : null
  const activeAgentList = useWhileActive(data.agentList, props.active)
  const { now } = activeAgentList
  const list = useMemo(
    () => buildAgentList(activeAgentList, { view, hostFilter, query: deferredQuery }),
    [activeAgentList, view, hostFilter, deferredQuery]
  )
  const hostById = useMemo(() => new Map(hosts.map((host) => [host.id, host])), [hosts])
  const nameDesktops = hosts.length > 1 && hostFilter === null
  const listed = useMemo(() => agentListRowsIn(list.sections), [list.sections])
  const unreadRows = useMemo(() => listed.filter((row) => row.unread === true), [listed])
  const clearableRows = useMemo(() => listed.filter((row) => row.clearable), [listed])
  const clearFinished = () => handlers.onClear(clearableRows)
  // The Done heading's Clear reaches Done and the idle fold under it; a failed agent under Failed stays.
  const clearSection = useCallback(
    (section: AgentListSection) => {
      const idle = list.sections.filter((entry) => entry.kind === 'idle')
      const rows = agentListRowsIn([section, ...idle]).filter((row) => row.clearable)
      return rows.length > 0 ? () => handlers.onClear(rows) : undefined
    },
    [handlers, list.sections]
  )
  const items = useMemo(
    () =>
      recomputeOn([disclosureRevision], () =>
        data.hostCatalogLoaded
          ? flattenAgentListItems(list.sections, view.groupBy, isDisclosureOpen)
          : []
      ),
    [data.hostCatalogLoaded, disclosureRevision, list.sections, view.groupBy]
  )
  const pullToRefresh = () => {
    setRefreshing(true)
    void data.refreshAgents().finally(() => setRefreshing(false))
  }
  const setView = (next: typeof view) => {
    stored.setValue(next)
    stored.persist(next)
  }

  const menuGroups: ActionSheetAction[][] = [
    [
      {
        id: 'mark-all-read',
        label: t('agents.options.markAllRead', 'Mark all read'),
        icon: CheckCheck,
        disabled: unreadRows.length === 0,
        onPress: () => props.handlers.onSetRead(unreadRows, true)
      },
      {
        id: 'clear-finished',
        label: t('agents.options.clearFinished', 'Clear finished'),
        icon: Trash2,
        disabled: clearableRows.length === 0,
        onPress: clearFinished
      }
    ]
  ]

  const filteredHosts = hosts.filter((host) => hostFilter === null || host.id === hostFilter)
  // A computer still dialing, or connected with its first list read pending, may yet have agents.
  const awaitingDesktop = filteredHosts.some((host) =>
    data.hostStates[host.id] === 'connected'
      ? !data.worktreeInfo[host.id]?.catalogUnavailable
      : !data.unreachableHosts.has(host.id)
  )
  const emptyState = (): ReactNode => {
    const trimmed = deferredQuery.trim()
    if (trimmed) {
      return (
        <AgentsEmpty
          title={t('agents.list.noMatches', 'No agents match “{{query}}”', { query: trimmed })}
        />
      )
    }
    if (hosts.length === 0) {
      return (
        <AgentsEmpty
          title={t('agents.list.emptyTitle', 'No agents running')}
          message={t('agents.list.pairComputer', 'Pair a computer to see its agents here.')}
        />
      )
    }
    // "No agents running" is only true of a computer that answered.
    if (!list.anyLive) {
      return awaitingDesktop ? (
        <MobileStateView loading title={t('agents.list.loading', 'Loading agents…')} />
      ) : (
        <AgentsEmpty
          title={t('agents.list.noComputerTitle', 'No computer connected')}
          message={t('agents.list.noComputerBody', 'Agents show up here once a computer connects.')}
        />
      )
    }
    return (
      <AgentsEmpty
        title={t('agents.list.emptyTitle', 'No agents running')}
        message={t(
          'agents.list.emptyBody',
          'Start an agent in any workspace and it shows up here.'
        )}
      />
    )
  }

  const renderItem = useCallback(
    ({ item }: { item: AgentListFlatItem }) => {
      if (item.kind === 'heading') {
        return (
          <View style={styles.content}>
            <AgentListSectionHeading
              section={item.section}
              host={item.section.hostId ? (hostById.get(item.section.hostId) ?? null) : null}
              nameDesktop={nameDesktops}
              first={item.first}
              now={now}
              onClear={item.section.kind === 'done' ? clearSection(item.section) : undefined}
            />
          </View>
        )
      }
      return (
        <MobileAgentFlatRowItem
          item={item}
          hostById={hostById}
          now={now}
          handlers={handlers}
          onToggle={toggleDisclosureKey}
        />
      )
    },
    [clearSection, handlers, hostById, nameDesktops, now, styles.content, toggleDisclosureKey]
  )

  // Pull to refresh needs the fold settled after the scroll, not snapped.
  const tabTitle = useMobileHomeTabTitle({ refreshable: true })
  const title = t('home.tabs.agents', 'Agents')
  const allComputers = t('agents.filterSheet.allComputers', 'All computers')
  const filteredTitle = useHostDisplay(hosts.find((host) => host.id === hostFilter) ?? null).title
  const label = hostFilter === null ? allComputers : filteredTitle
  const computerOptions = useMemo(
    () => [{ value: ALL_COMPUTERS, label: allComputers }, ...hostPickerOptions(t, [...hosts])],
    [allComputers, hosts, t]
  )
  const { computer, picker } = useHomeTabComputer({
    label,
    state: hostFilter === null ? null : (data.hostStates[hostFilter] ?? 'disconnected'),
    pickerTitle: t('agents.filterSheet.computer', 'Computer'),
    options: computerOptions,
    selected: hostFilter ?? ALL_COMPUTERS,
    onPick: (value) => setPickedHost(value === ALL_COMPUTERS ? null : value),
    chooseLabel: t('home.tabs.chooseComputer', '{{desktop}}, choose another computer', {
      desktop: label
    })
  })
  // One computer has nothing to choose between, and its agents need no name.
  const shownComputer = hosts.length > 1 ? computer : null

  return (
    <>
      <MobileHomeTabHeader
        title={title}
        tabTitle={tabTitle}
        computer={shownComputer}
        trailing={
          <NavBarButton
            ref={moreRef}
            icon={Ellipsis}
            accessibilityLabel={t('agents.options.more', 'More')}
            active={menuOpen}
            onPress={() => setMenuOpen(true)}
          />
        }
      />
      <AgentRowVisibilityContext value={viewability.store}>
        <ScrollAnimated.FlatList
          {...tabTitle.scrollProps}
          {...viewability.listProps}
          data={items}
          extraData={colorScheme}
          keyExtractor={itemKey}
          renderItem={renderItem}
          ListHeaderComponent={
            <MobileHomeTabTitle title={title} tabTitle={tabTitle} computer={shownComputer} />
          }
          ListEmptyComponent={
            data.hostCatalogLoaded && items.length === 0 ? (
              <View style={styles.content}>{emptyState()}</View>
            ) : undefined
          }
          initialNumToRender={12}
          maxToRenderPerBatch={10}
          windowSize={5}
          // Avoid Android blanking clipped subviews inside a display:none tab pane on re-show.
          removeClippedSubviews={false}
          contentContainerStyle={[
            { paddingBottom: barHeight + spacing.sm },
            isWideLayout && { maxWidth: contentMaxWidth, width: '100%', alignSelf: 'center' }
          ]}
          keyboardShouldPersistTaps="handled"
          // RN Web dismisses on-drag for any scroll, including one caused by narrowing search.
          keyboardDismissMode={Platform.OS === 'web' ? 'none' : 'on-drag'}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={pullToRefresh}
              tintColor={colors.textSecondary}
              colors={[colors.textSecondary]}
            />
          }
        />
      </AgentRowVisibilityContext>
      {props.active ? (
        <MobileHomeAgentsBottomBar
          query={query}
          onQueryChange={setQuery}
          onCoveredHeightChange={onBarHeight}
          onNewWorkspace={props.onNewWorkspace}
          hosts={hosts}
          view={view}
          onViewChange={setView}
        />
      ) : null}
      <PullDownMenu
        visible={menuOpen}
        anchorRef={moreRef}
        groups={menuGroups}
        onClose={() => setMenuOpen(false)}
      />
      {picker}
    </>
  )
}

// The picker's value for every computer at once; host ids are never empty.
const ALL_COMPUTERS = ''
const itemKey = (item: AgentListFlatItem) => item.key

/** `value` while `active`; hidden, the last shown one, so a hidden tab's list stays idle. */
function useWhileActive<T>(value: T, active: boolean): T {
  const [kept, setKept] = useState(value)
  if (active && kept !== value) {
    setKept(value)
  }
  return active ? value : kept
}

function AgentListSectionHeading(props: {
  section: AgentListSection
  host: HostProfile | null
  nameDesktop: boolean
  first: boolean
  now: number
  /** The Done heading's "Clear": the same as Clear finished. */
  onClear?: () => void
}) {
  const homeListStyles = useThemedStyles(homeListStylesSheet)
  const t = useMobileTranslation()
  const { section } = props
  const desktop = useHostDisplay(props.host).title
  if (section.kind === 'idle') {
    return <View style={homeListStyles.headinglessGroup} />
  }
  const titles: Partial<Record<AgentListSection['kind'], string>> = {
    'needs-you': t('agents.sections.needsYou', 'Needs you'),
    failed: t('agents.sections.failed', 'Failed'),
    working: t('agents.sections.working', 'Working'),
    done: t('agents.sections.done', 'Done'),
    search: t('agents.sections.results', 'Results'),
    desktop
  }
  const counted = section.kind !== 'workspace' && section.kind !== 'project'
  const seen = section.lastSeen
  const seenAgo =
    seen?.at === undefined
      ? null
      : props.now - seen.at < 60_000
        ? null
        : formatTimeAgo(seen.at, props.now, t)
  const aside = seen
    ? seen.offline
      ? seen.at === undefined
        ? t('agents.sections.offline', 'Offline')
        : seenAgo
          ? t('agents.sections.offlineSeenAgo', 'Offline · seen {{ago}} ago', { ago: seenAgo })
          : t('agents.sections.offlineSeenJustNow', 'Offline · seen just now')
      : seenAgo
        ? t('agents.sections.seenAgo', 'Seen {{ago}} ago', { ago: seenAgo })
        : t('agents.sections.seenJustNow', 'Seen just now')
    : props.nameDesktop && (section.kind === 'workspace' || section.kind === 'project')
      ? desktop
      : undefined
  return (
    <MobileHomeSectionHeading
      title={titles[section.kind] ?? section.title ?? ''}
      count={counted ? section.rows.length : undefined}
      aside={props.onClear ? t('agents.sections.clear', 'Clear') : aside}
      asideIcon={seen?.offline ? WifiOff : undefined}
      onAsidePress={props.onClear}
      first={props.first}
    />
  )
}

function AgentsEmpty(props: { title: string; message?: string }) {
  return <MobileHomeTabEmpty icon={SquareTerminal} {...props} />
}

const stylesSheet = themedStyleSheet(() => ({
  content: { paddingHorizontal: spacing.lg }
}))
