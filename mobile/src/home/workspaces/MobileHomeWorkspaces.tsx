import { FolderGit2, Plus, ListFilter } from 'lucide-react-native'
import { useCallback, useMemo, useState, type ReactElement } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { View, type RefreshControlProps, type StyleProp, type ViewStyle } from 'react-native'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { botHomeWorktreeId } from '../../bots/core/host-bots-read'
import { openListedBotGroup } from '../../bots/listed-bot-group'
import { MobileStateView } from '../../components/feedback/MobileStateView'
import { BottomSearchBar } from '../../components/nav-bar/BottomSearchBar'
import { groupByChoices } from '../../host-screen/workspace-options/workspace-option-controls-copy'
import { WorkspaceOptionsDrawer } from '../../host-screen/workspace-options/workspace-options-sheet'
import type { WorkspaceOptionsModel } from '../../host-screen/workspace-options/workspace-options-model'
import type { Translate } from '../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { worktreeReadStateWrite } from '../../host-screen/workspace-actions/workspace-row-menu-operations'
import { useOpenMobileSession } from '../../session/use-open-mobile-session'
import { spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useRowDeletes } from '../../worktree/catalog/row-deletes'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import type { MobileHomeData } from '../use-mobile-home-data'
import { MobileHomeTabEmpty } from '../tabs/MobileHomeTabEmpty'
import type { MobileHomeTabTitleState } from '../tabs/MobileHomeTabHeader'
import { useOrderHold, useStillWhileHeld } from '../tabs/use-list-order-hold'
import { useWhileActive } from '../tabs/use-while-active'
import { homeComputerTitle, useHomeWorkspaceSections } from './use-home-workspace-sections'
import type { useHomeWorkspaceView } from './use-home-workspace-view'
import { withRowEdits, type useHomeWorkspaceSheets } from './use-home-workspace-sheets'
import { MobileHomeWorkspaceList } from './MobileHomeWorkspaceList'
import { SearchScroll } from '../../components/list/SearchScroll'

const COMPUTER_GROUP = 'computer'

const homeGroupByChoices = (t: Translate) => [
  ...groupByChoices(t),
  { id: COMPUTER_GROUP, label: t('homeWorkspaces.groupByComputer', 'Computer') }
]

/** The Workspaces tab's list: every computer's workspaces in the desktop list's shape, with its options. */
export function MobileHomeWorkspaces(props: {
  data: MobileHomeData
  active: boolean
  /** The field's text; the list filters by `search`, which waits for typing to pause. */
  query: string
  search: string
  onQueryChange: (query: string) => void
  workspaceView: ReturnType<typeof useHomeWorkspaceView>
  tabTitle: MobileHomeTabTitleState
  refreshControl: ReactElement<RefreshControlProps>
  contentContainerStyle: StyleProp<ViewStyle>
  onCoveredHeightChange: (height: number) => void
  onNewWorkspace?: () => void
  rowPresses: Pick<ReturnType<typeof useHomeWorkspaceSheets>, 'edits' | 'onRowPatched' | 'pressRow'>
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const { data, search } = props
  const { edits, onRowPatched, pressRow } = props.rowPresses
  const deletes = useRowDeletes()
  const hosts = data.sortedHosts
  const editedInfo = useMemo(
    () =>
      Object.fromEntries(
        Object.entries(data.keptWorkspaces).map(([id, info]) => [
          id,
          withRowEdits(info, edits[id], deletes.get(id))
        ])
      ),
    [data.keptWorkspaces, edits, deletes]
  )
  const orderHold = useOrderHold(props.active, props.tabTitle.scrollProps.onScroll)
  const worktreeInfo = useStillWhileHeld(
    useWhileActive(editedInfo, props.active),
    orderHold.holding
  )
  const { value, settings } = props.workspaceView
  const [optionsOpen, setOptionsOpen] = useState(false)
  const listed = useHomeWorkspaceSections({
    hosts,
    clients: data.allClients,
    active: props.active && data.homeFocused,
    worktreeInfo,
    answering: data.answers.answering,
    value,
    search
  })
  const openMobileSession = useOpenMobileSession()
  const queryClient = useQueryClient()
  const { router } = data
  const botRows = data.bots.rows
  const { computerOf } = listed
  const computerOfRow = useCallback((row: Worktree) => computerOf.get(row), [computerOf])
  const computerTitles = useMemo(
    () => new Map(hosts.map((host) => [host.id, homeComputerTitle(host)])),
    [hosts]
  )
  // Only a list that really mixes computers names them; one computer on every row tells you nothing.
  const mixesComputers = useMemo(
    () => new Set(listed.rows.map((row) => computerOf.get(row))).size > 1,
    [listed.rows, computerOf]
  )
  const { answering } = data.answers
  const isAway = useCallback(
    (row: Worktree) => !answering.has(computerOf.get(row) ?? ''),
    [answering, computerOf]
  )
  const computerTitle = useCallback(
    (row: Worktree) => {
      const hostId = mixesComputers ? computerOf.get(row) : undefined
      return hostId ? (computerTitles.get(hostId) ?? null) : null
    },
    [mixesComputers, computerOf, computerTitles]
  )
  const open = useCallback(
    (row: Worktree, hostId?: string, paneKey?: string) => {
      if (!hostId) {
        return
      }
      if (row.unread) {
        readOnArrival(data.allClients, hostId, row, onRowPatched)
      }
      const executionHost = row.hostId?.startsWith('runtime:') ? row.hostId : undefined
      // A group's folder has no tabs of its own: its room is what the row names.
      const room = botRows.find(
        (bot) =>
          bot.kind === 'group' &&
          bot.pairedHostId === hostId &&
          bot.executionHost === (executionHost ?? LOCAL_EXECUTION_HOST_ID) &&
          botHomeWorktreeId(bot.group) === row.worktreeId
      )
      if (room?.kind === 'group') {
        openListedBotGroup(queryClient, router, room)
        return
      }
      openMobileSession({
        hostId,
        worktreeId: row.worktreeId,
        name: row.displayName.trim() || row.repo,
        ...(executionHost ? { executionHost } : {}),
        // This list spans computers, so Back returns here rather than to one computer's list.
        standalone: true,
        ...(paneKey ? { paneKey } : {})
      })
    },
    [openMobileSession, botRows, data.allClients, onRowPatched, queryClient, router]
  )
  const press = useCallback(
    (row: Worktree, hostId: string | undefined, swiped: boolean) => {
      if (hostId) {
        const computer = mixesComputers ? computerTitles.get(hostId) : undefined
        pressRow({ row, hostId, swiped, computer })
      }
    },
    [mixesComputers, computerTitles, pressRow]
  )
  const openMenu = useCallback((row: Worktree, id?: string) => press(row, id, false), [press])
  const askDelete = useCallback((row: Worktree, id?: string) => press(row, id, true), [press])

  const { visibleComputerIds } = listed
  const optionHosts = useMemo(
    () => hosts.map((host) => ({ id: host.id, label: homeComputerTitle(host) })),
    [hosts]
  )
  const model: WorkspaceOptionsModel = {
    view: value.view,
    settings,
    groupBy: {
      selected: value.groupByComputer ? COMPUTER_GROUP : value.view.groupBy,
      choices: homeGroupByChoices,
      onSelect: (id) => {
        const choice = groupByChoices(t).find((candidate) => candidate.id === id)
        settings.setGroupBy(choice ? choice.id : COMPUTER_GROUP)
      }
    },
    hostFilter: {
      hosts: optionHosts,
      visible: visibleComputerIds,
      checked: (host) => visibleComputerIds?.includes(host.id) ?? false,
      toggle: (host) => {
        const shown = visibleComputerIds ?? []
        const next = shown.includes(host.id)
          ? shown.filter((id) => id !== host.id)
          : [...shown, host.id]
        // Hiding every computer would leave nothing to list.
        if (next.length === 0) {
          return undefined
        }
        return () => settings.setVisibleComputers(next.length === optionHosts.length ? null : next)
      },
      toggleAll: () =>
        settings.setVisibleComputers(
          visibleComputerIds || !optionHosts[0] ? null : [optionHosts[0].id]
        ),
      hasRemote: optionHosts.length > 1
    },
    uniqueRepos: listed.uniqueRepos,
    projectOrderBy: listed.projectOrderBy,
    activeFilterCount: listed.activeFilterCount,
    showClearProjectFilter: listed.showClearProjectFilter,
    mayHaveServerHosts: listed.rows.some((row) => row.desktopOtherClient === true),
    hasFolderWorkspaces: listed.rows.some((row) => row.workspaceKind === 'folder-workspace'),
    pendingLine: null
  }

  const emptyState = (): ReactElement => {
    const trimmed = search.trim()
    if (trimmed) {
      return (
        <WorkspacesEmpty
          title={t('homeWorkspaces.noMatches', 'No workspaces match “{{query}}”', {
            query: trimmed
          })}
        />
      )
    }
    if (hosts.length === 0) {
      return (
        <WorkspacesEmpty
          title={t('homeWorkspaces.emptyTitle', 'No workspaces')}
          message={t('homeWorkspaces.pairComputer', 'Pair a computer to see its workspaces here.')}
        />
      )
    }
    const shown = hosts.filter(
      (host) => !visibleComputerIds || visibleComputerIds.includes(host.id)
    )
    const known = shown.some(({ id }) => {
      const rows = worktreeInfo[id]?.rows
      return rows && (rows.length > 0 || answering.has(id))
    })
    if (!known) {
      const waiting = shown.some((host) =>
        data.hostStates[host.id] === 'connected'
          ? !worktreeInfo[host.id]?.catalogUnavailable
          : !data.unreachableHosts.has(host.id)
      )
      return waiting ? (
        <MobileStateView loading title={t('homeWorkspaces.loading', 'Loading workspaces…')} />
      ) : (
        <WorkspacesEmpty
          title={t('agents.list.noComputerTitle', 'No computer connected')}
          message={t(
            'homeWorkspaces.noComputerBody',
            'Workspaces show up here once a computer connects.'
          )}
        />
      )
    }
    return listed.activeFilterCount > 0 ? (
      <WorkspacesEmpty
        title={t('homeWorkspaces.filteredTitle', 'No workspaces match these filters')}
        action={{
          label: t('homeWorkspaces.clearFilters', 'Clear filters'),
          onPress: settings.clearFilters
        }}
      />
    ) : (
      <WorkspacesEmpty
        title={t('homeWorkspaces.emptyTitle', 'No workspaces')}
        message={t('homeWorkspaces.emptyBody', 'Create a workspace and it shows up here.')}
      />
    )
  }

  const filterCount = listed.activeFilterCount
  return (
    <>
      <MobileHomeWorkspaceList
        sections={listed.sections}
        repoById={listed.repoById}
        view={value.view}
        collapsedGroups={listed.collapsedGroups}
        searching={search.trim().length > 0}
        byComputer={value.groupByComputer}
        computerOf={computerOfRow}
        tabTitle={props.tabTitle}
        holdProps={orderHold.scrollProps}
        onOpen={open}
        onOpenMenu={openMenu}
        onDelete={askDelete}
        onToggleCollapsed={settings.toggleCollapsed}
        onToggleLineage={settings.toggleWorktreeLineage}
        empty={data.hostCatalogLoaded ? <View style={styles.content}>{emptyState()}</View> : null}
        refreshControl={props.refreshControl}
        contentContainerStyle={props.contentContainerStyle}
        allRows={listed.rows}
        lineageScopeOf={listed.lineageScopeOf}
        computerTitle={computerTitle}
        isAway={isAway}
      />
      <SearchScroll query={search} list={props.tabTitle.list} />
      {props.active ? (
        <BottomSearchBar
          value={props.query}
          onChangeText={props.onQueryChange}
          placeholder={t('homeWorkspaces.search', 'Search workspaces')}
          // The tab bar under it already keeps clear of the home indicator.
          bottomInset={0}
          grouped
          inColumn
          leading={{
            icon: ListFilter,
            accessibilityLabel:
              filterCount === 0
                ? t('hostScreen.workspaceOptionsSheet.workspaceOptions', 'Workspace options')
                : t('agents.filterSheet.activeLabel', 'Filter, {{count}} active', {
                    count: filterCount
                  }),
            onPress: () => setOptionsOpen(true),
            badge: filterCount
          }}
          primary={
            hosts.length > 0
              ? {
                  icon: Plus,
                  accessibilityLabel: t('home.bottomBar.new', 'New'),
                  onPress: () => props.onNewWorkspace?.(),
                  disabled: !props.onNewWorkspace
                }
              : undefined
          }
          onCoveredHeightChange={props.onCoveredHeightChange}
        />
      ) : null}
      <WorkspaceOptionsDrawer
        model={model}
        visible={optionsOpen}
        onClose={() => setOptionsOpen(false)}
      />
    </>
  )
}

function WorkspacesEmpty(props: {
  title: string
  message?: string
  action?: { label: string; onPress: () => void }
}) {
  return <MobileHomeTabEmpty icon={FolderGit2} {...props} />
}

const stylesSheet = themedStyleSheet(() => ({
  content: { paddingHorizontal: spacing.lg }
}))

// Opening a workspace reads its flag, as arriving at it on the desktop does.
// A row relayed from another server needs that server's route, which Home doesn't hold, so it keeps its flag.
function readOnArrival(
  clients: MobileHomeData['allClients'],
  hostId: string,
  row: Worktree,
  onRowPatched: ReturnType<typeof useHomeWorkspaceSheets>['onRowPatched']
): void {
  const entry = clients.find((candidate) => candidate.hostId === hostId)
  if (!entry || entry.state !== 'connected' || row.hostId?.startsWith('runtime:')) {
    return
  }
  const settle = onRowPatched(hostId, row, { unread: false })
  void worktreeReadStateWrite
    .request(entry.client, { worktree: `id:${row.worktreeId}`, isUnread: false })
    .then((reply) => worktreeReadStateWrite.interpret(reply).accepted)
    .catch((error: unknown) => {
      console.warn('[home] could not read the workspace on open', error)
      return false
    })
    .then((accepted) => settle({ unread: !accepted }))
}
