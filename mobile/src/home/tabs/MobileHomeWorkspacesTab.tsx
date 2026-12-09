import { ChevronRight, FolderGit2, WifiOff } from 'lucide-react-native'
import { Fragment, useMemo, useState, type ReactNode } from 'react'
import { Animated as ScrollAnimated, Pressable, RefreshControl, Text, View } from 'react-native'
import { useQueries, type QueryObserverResult } from '@tanstack/react-query'
import { AgentSpinner } from '../../agents/presentation/AgentSpinner'
import { MobileStateView } from '../../components/feedback/MobileStateView'
import { hostPickerOptions } from '../../host-catalog/selection/use-connected-host-picker'
import type { HostProfile } from '../../host-catalog/host-profile'
import { useHostDisplay } from '../../host-descriptors/use-host-display'
import {
  HOST_LIST_POLL_MS,
  HOST_LIST_TARGET,
  NO_HOST_LIST_INPUT
} from '../../host-screen/catalog/host-list-queries'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useResponsiveLayout } from '../../layout/responsive-layout'
import { hostObserverOptions } from '../../query/host-query'
import { useOpenMobileSession } from '../../session/use-open-mobile-session'
import { spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import type { ServerWorkspaces } from '../../worktree/execution-hosts/server-workspaces'
import { getWorktreeRowIdentity } from '../../worktree/row-presentation/worktree-host-row-identity'
import {
  getWorktreeDotStatus,
  hasWorktreeAgentState
} from '../../worktree/workspace-list/workspace-list-ordering'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import { homeListStylesSheet } from '../home-list-styles'
import { MobileHomeSectionHeading } from '../MobileHomeSectionHeading'
import type { MobileHomeData } from '../use-mobile-home-data'
import { homeServerWorkspacesQuery } from '../workspaces/home-server-workspaces-query'
import {
  buildHomeWorkspaceSections,
  type HomeWorkspaceSection
} from '../workspaces/home-workspace-sections'
import { MobileHomeTabEmpty } from './MobileHomeTabEmpty'
import { useHomeTabComputer } from './MobileHomeTabComputer'
import {
  MobileHomeTabHeader,
  MobileHomeTabTitle,
  useMobileHomeTabTitle
} from './MobileHomeTabHeader'

// The picker's value for every computer at once; host ids are never empty.
const ALL_COMPUTERS = ''

const combineServerReads = (results: QueryObserverResult<ServerWorkspaces>[]) => ({
  data: results.map((result) => result.data),
  refetch: () => Promise.all(results.map((result) => result.refetch().catch(() => undefined)))
})

/** Every workspace on every paired computer and the servers they relay, one section each. */
export function MobileHomeWorkspacesTab(props: {
  data: MobileHomeData
  /** The tab is showing on a focused Home: only then are relayed server rows read. */
  subscribed: boolean
  bottomInset: number
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const { isWideLayout, contentMaxWidth } = useResponsiveLayout()
  const { data } = props
  const hosts = data.sortedHosts
  const [pickedHost, setPickedHost] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  // An unpaired computer's filter falls back to every computer.
  const hostFilter = hosts.some((host) => host.id === pickedHost) ? pickedHost : null

  // Execution hosts' notices are not relayed, so server rows poll as the host screen's do.
  const serverQueries = useMemo(() => {
    const clients = new Map(data.allClients.map((entry) => [entry.hostId, entry.client]))
    return hosts.map((host) => ({
      ...hostObserverOptions(
        homeServerWorkspacesQuery,
        data.hostStates[host.id] === 'connected' ? (clients.get(host.id) ?? null) : null,
        host.id,
        HOST_LIST_TARGET,
        NO_HOST_LIST_INPUT
      ),
      refetchInterval: HOST_LIST_POLL_MS
    }))
  }, [hosts, data.allClients, data.hostStates])
  const servers = useQueries({
    queries: serverQueries,
    combine: combineServerReads,
    subscribed: props.subscribed
  })
  const serverWorkspaces = useMemo(() => {
    const byHost: Record<string, ServerWorkspaces | undefined> = {}
    hosts.forEach((host, at) => {
      byHost[host.id] = servers.data[at]
    })
    return byHost
  }, [hosts, servers.data])

  const now = data.agentList.now
  const sections = useMemo(
    () =>
      buildHomeWorkspaceSections({
        hosts,
        worktreeInfo: data.worktreeInfo,
        serverWorkspaces,
        hostFilter,
        now
      }),
    [hosts, data.worktreeInfo, serverWorkspaces, hostFilter, now]
  )

  const pullToRefresh = () => {
    setRefreshing(true)
    void Promise.all([data.refreshAgents(), servers.refetch()]).finally(() => setRefreshing(false))
  }

  const tabTitle = useMobileHomeTabTitle({ refreshable: true })
  const title = t('home.tabs.workspaces', 'Workspaces')
  const allComputers = t('agents.filterSheet.allComputers', 'All computers')
  const filteredTitle = useHostDisplay(hosts.find((host) => host.id === hostFilter) ?? null).title
  const label = hostFilter === null ? allComputers : filteredTitle
  const computerOptions = useMemo(
    () => [{ value: ALL_COMPUTERS, label: allComputers }, ...hostPickerOptions([...hosts])],
    [allComputers, hosts]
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
  const shownComputer = hosts.length > 1 ? computer : null

  const body = (): ReactNode => {
    if (!data.hostCatalogLoaded) {
      return null
    }
    if (hosts.length === 0) {
      return (
        <MobileHomeTabEmpty
          icon={FolderGit2}
          title={t('home.workspacesTab.emptyTitle', 'No workspaces')}
          message={t(
            'home.workspacesTab.pairComputer',
            'Pair a computer to see its workspaces here.'
          )}
        />
      )
    }
    if (sections.every((section) => section.rows === null)) {
      return data.hostsConnecting ? (
        <MobileStateView loading title={t('home.workspacesTab.loading', 'Loading workspaces…')} />
      ) : (
        <MobileHomeTabEmpty
          icon={FolderGit2}
          title={t('agents.list.noComputerTitle', 'No computer connected')}
          message={t(
            'home.workspacesTab.noComputerBody',
            'Workspaces show up here once a computer connects.'
          )}
        />
      )
    }
    return sections.map((section, index) => (
      <WorkspaceSection
        key={section.key}
        section={section}
        host={hosts.find((host) => host.id === section.pairedHostId) ?? null}
        offline={data.unreachableHosts.has(section.pairedHostId)}
        first={index === 0}
      />
    ))
  }

  return (
    <>
      <MobileHomeTabHeader title={title} tabTitle={tabTitle} computer={shownComputer} />
      <ScrollAnimated.ScrollView
        {...tabTitle.scrollProps}
        contentContainerStyle={[
          { paddingBottom: props.bottomInset },
          isWideLayout && { maxWidth: contentMaxWidth, width: '100%', alignSelf: 'center' }
        ]}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={pullToRefresh}
            tintColor={colors.textSecondary}
            colors={[colors.textSecondary]}
          />
        }
      >
        <MobileHomeTabTitle title={title} tabTitle={tabTitle} computer={shownComputer} />
        <View style={styles.content}>{body()}</View>
      </ScrollAnimated.ScrollView>
      {picker}
    </>
  )
}

function WorkspaceSection(props: {
  section: HomeWorkspaceSection
  host: HostProfile | null
  offline: boolean
  first: boolean
}) {
  const t = useMobileTranslation()
  const list = useThemedStyles(homeListStylesSheet)
  const styles = useThemedStyles(stylesSheet)
  const openMobileSession = useOpenMobileSession()
  const desktop = useHostDisplay(props.host).title
  const { section } = props
  const { server, rows } = section
  // A server the desktop can't reach for the phone lists its rows but can't open them.
  const opens = server === undefined || server.relay === 'ready'
  const aside = server
    ? server.relay === 'update-needed'
      ? t('home.workspacesTab.serverNeedsUpdate', 'Needs update · via {{desktop}}', { desktop })
      : server.relay === 'unavailable'
        ? t('home.workspacesTab.serverUnavailable', 'Unavailable · via {{desktop}}', { desktop })
        : t('home.workspacesTab.viaDesktop', 'via {{desktop}}', { desktop })
    : rows === null
      ? props.offline
        ? t('agents.sections.offline', 'Offline')
        : t('home.workspacesTab.connecting', 'Connecting…')
      : undefined
  const open = (row: Worktree) =>
    openMobileSession({
      hostId: section.pairedHostId,
      worktreeId: row.worktreeId,
      name: row.displayName || row.repo,
      // Home's lists span computers, so Back returns here rather than to one computer's list.
      standalone: true,
      ...(server ? { executionHost: server.hostId } : {})
    })
  return (
    <View>
      <MobileHomeSectionHeading
        title={server?.label ?? desktop}
        count={rows?.length}
        aside={aside}
        asideIcon={rows === null && props.offline ? WifiOff : undefined}
        first={props.first}
      />
      {rows && rows.length > 0 ? (
        <View style={list.group}>
          {rows.map((row, index) => (
            <Fragment key={getWorktreeRowIdentity(row)}>
              {index > 0 ? <View style={list.separator} /> : null}
              <WorkspaceRow row={row} disabled={!opens} onOpen={open} />
            </Fragment>
          ))}
        </View>
      ) : rows ? (
        <Text style={[list.detail, styles.none]}>
          {t('home.workspacesTab.none', 'No workspaces')}
        </Text>
      ) : null}
    </View>
  )
}

function WorkspaceRow(props: {
  row: Worktree
  disabled: boolean
  onOpen: (row: Worktree) => void
}) {
  const list = useThemedStyles(homeListStylesSheet)
  const colors = useMobileColors()
  const { row } = props
  const name = row.displayName || row.repo
  const detail = [row.repo, row.branch].filter(Boolean).join(' · ')
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={detail ? `${name}, ${detail}` : name}
      accessibilityState={{ disabled: props.disabled }}
      disabled={props.disabled}
      onPress={() => props.onOpen(row)}
      style={({ pressed }) => [
        list.row,
        pressed && list.rowPressed,
        props.disabled && list.rowDisabled
      ]}
    >
      <View style={list.status}>
        <AgentSpinner status={hasWorktreeAgentState(row) ? getWorktreeDotStatus(row) : null} />
      </View>
      <View style={list.text}>
        <Text style={list.title} numberOfLines={1}>
          {name}
        </Text>
        {detail ? (
          <Text style={list.subtitle} numberOfLines={1}>
            {detail}
          </Text>
        ) : null}
      </View>
      <View style={list.trailing}>
        <ChevronRight size={15} color={colors.textMuted} strokeWidth={2.2} />
      </View>
    </Pressable>
  )
}

const stylesSheet = themedStyleSheet(() => ({
  content: { paddingHorizontal: spacing.lg },
  none: { paddingHorizontal: spacing.lg }
}))
