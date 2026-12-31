import { useCallback, useEffect, useMemo, useRef } from 'react'
import { Platform, SectionList, View } from 'react-native'
import { RefreshControl } from '../../components/list/RefreshControl'
import { useMobileBotsListParts } from '../../bots/use-mobile-bots-list-parts'
import { MobileHostFleetSection } from '../../fleet/MobileHostFleetSection'
import type { MobileBotGroupEditor } from '../../bots/use-mobile-bot-group-editor'
import { useOptionalHostProtocolGates } from '../../components/host-connection/host-protocol-gates-context'
import { isComputerOff, isConnectionOutage } from '../../transport/connection/connection-health'
import { WorktreeListRow } from '../../worktree/row-presentation/WorktreeListRow'
import { worktreeListRowStylesSheet as rowStylesSheet } from '../../worktree/row-presentation/worktree-list-row-styles'
import { spacing } from '../../theme/mobile-theme'
import { useMobileColorScheme, useMobileColors } from '../../theme/use-mobile-color-scheme'
import { getWorktreeRowIdentity } from '../../worktree/row-presentation/worktree-host-row-identity'
import {
  HostWorkspaceListReopen,
  HostWorkspaceListStates
} from '../../worktree/execution-hosts/host-workspace-list-states'
import { selectHostWorkspaceListState } from '../../worktree/execution-hosts/host-workspace-list-state'
import {
  getWorktreeDotStatus,
  hasWorktreeAgentState
} from '../../worktree/workspace-list/workspace-list-ordering'
import type {
  Section,
  WorkspaceListItem,
  Worktree
} from '../../worktree/workspace-list/workspace-list-types'
import { MOBILE_PROJECT_ADMISSION_RUNTIME_CAPABILITY } from '#shared/remote-runtime/protocol/mobile-runtime-capabilities'
import { DEFAULT_REPO_BADGE_COLOR } from '#shared/repository/appearance/repo-badge-color'
import { getWorktreeCardDetails } from '#shared/worktree/row-display/card-properties'
import { hostScreenStylesSheet as stylesSheet } from '../host-screen-styles'
import { useRepoLookById } from '../catalog/host-repo-looks'
import { HostListHeader } from './host-list-header'
import { HostListSkeleton } from './host-list-skeleton'
import { useSessionReadAhead } from './use-session-read-ahead'
import { useSlowPendingKeys } from './use-slow-pending-keys'
import { FoldFooter, FoldRow } from '../../components/list/section-fold'
import { ArrivalFade } from '../../components/motion/ArrivalFade'
import { ListMoves } from '../../components/motion/ListMoves'
import { useHostListFolds } from './host-list-fold'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { useHostMutationDrafts } from '../../query/host-mutation-drafts'
import type { HostScreenController } from '../use-host-screen-controller'
import { isWorktreePinned } from '../../worktree/workspace-list/workspace-list-sections'
import { swipeable, unsavedRename } from './host-workspace-row-edits'
import { useThemedStyles } from '../../theme/themed-styles'
import { useLatch, useWaitOver } from '../../home/feed-preview-layout'
import { SimpleSectionBlock } from '../../home/list-style/SimpleSectionHeading'
import { SimpleWorkspaceRow } from '../../home/list-style/SimpleWorkspaceRow'
import { isLastLineageChild } from '../../home/list-style/simple-workspace-fold'
import {
  useChildrenNeedingYou,
  useCombinedFoldPhase,
  useInactiveFolds
} from '../../home/list-style/use-simple-workspace-parts'
import { useLineageFolds } from '../../home/list-style/use-lineage-folds'
import { useActiveWorktreeScroll } from '../../hooks/use-active-worktree-scroll'
import { dragDismissesKeyboard } from '../../platform/keyboard/drag-dismisses-keyboard'
import { SearchScroll } from '../../components/list/SearchScroll'

// Past this, grey rows say too little: the list says in words that it is still loading.
const LATE_ANSWER_MS = 5_000
const BOTS_BEHIND_ROWS_MS = 1_000

export function HostWorkspaceList({
  controller,
  botGroupEditor,
  bottomBarHeight
}: {
  controller: HostScreenController
  botGroupEditor: MobileBotGroupEditor
  /** The bottom bar floats over the list's end; rows pad by it so the last one stays reachable. */
  bottomBarHeight: number
}) {
  const styles = useThemedStyles(stylesSheet)
  const rowStyles = useThemedStyles(rowStylesSheet)
  const colors = useMobileColors()
  const colorScheme = useMobileColorScheme()
  const {
    actions,
    catalog,
    connState,
    contentMaxWidth,
    displayWorktrees,
    embedded,
    hostId,
    insets,
    isReadOnly,
    isWideLayout,
    router,
    sectionsResult,
    settings,
    state
  } = controller
  const { sections, repoById } = sectionsResult
  const chatsHidden = useOptionalHostProtocolGates()?.agentSessionsHidden === true
  const bots = useMobileBotsListParts(controller, botGroupEditor)
  const { pending } = settings.pendingViewChanges
  // A collapse the desktop has not answered within SLOW_PENDING_MS spins on its header.
  const pendingCollapseKeys = useSlowPendingKeys(
    useMemo(
      () => new Set(pending.flatMap((change) => (change.kind === 'collapse' ? [change.key] : []))),
      [pending]
    )
  )
  const refused = controller.connectionVerdict.kind === 'auth-failed'
  // Project names alone would read as empty projects, so they wait for the first rows.
  const rowsLoaded = controller.feed ? controller.feed.kind === 'ready' : state.worktreesLoaded
  const displayCount = controller.feed ? sections.length : displayWorktrees.length
  const rowsDue =
    !rowsLoaded &&
    selectHostWorkspaceListState({
      connState,
      connectionVerdict: controller.connectionVerdict,
      worktreesLoaded: rowsLoaded,
      displayCount,
      sectionCount: sections.length,
      catalogError: state.catalogError
    }) === 'loading'
  const openedEmpty = useLatch(rowsDue)
  const answerIsLate = useWaitOver(rowsDue, LATE_ANSWER_MS)
  // A first open also waits a moment for its bots, whose rows would push the projects down.
  const botsAreLate = useWaitOver(openedEmpty && !rowsDue, BOTS_BEHIND_ROWS_MS)
  const botsDue =
    openedEmpty && displayCount > 0 && controller.botsLoading && !botsAreLate && !answerIsLate
  const firstRowsIn = useLatch(!rowsDue && !botsDue)
  const waitsForRows = rowsDue || !firstRowsIn
  const hasRows = sections.length > 0 && !refused && !waitsForRows
  // Offline, the rows stay readable from the last read, quieter than live ones.
  const { connectionVerdict } = controller
  const offline = isConnectionOutage(connectionVerdict)
  const renameDrafts = useHostMutationDrafts()
  const repoLookById = useRepoLookById(repoById)
  const { worktreeCardProperties, compactWorktreeCards, newCardStyle } = state.view
  const cardDetails = useMemo(
    () => getWorktreeCardDetails(worktreeCardProperties, { compactWorktreeCards, newCardStyle }),
    [worktreeCardProperties, compactWorktreeCards, newCardStyle]
  )
  const { collapsedGroups } = controller
  const isSearching = state.search.trim().length > 0
  // The list stays mounted through a search nothing matches, to come back to its place after.
  const showsList =
    hasRows || (isSearching && !refused && !waitsForRows && controller.feed?.kind !== 'reopen')
  const { groupBy, agentActivityDisplayMode } = state.view
  const { toggleCollapsed: saveCollapsed, toggleWorktreeLineage } = settings
  const reduced = useReduceMotion()
  const childrenNeedingYou = useChildrenNeedingYou(displayWorktrees, getWorktreeRowIdentity)
  const holdsAttention = useCallback(
    ({ row }: WorkspaceListItem) => (childrenNeedingYou.get(getWorktreeRowIdentity(row)) ?? 0) > 0,
    [childrenNeedingYou]
  )
  const inactive = useInactiveFolds(sections, !isSearching, holdsAttention, reduced)
  const folds = useHostListFolds({
    sections: inactive.sections,
    collapsedGroups,
    toggleCollapsed: saveCollapsed,
    reduced
  })
  const toggleCollapsed = folds.toggle
  const lineage = useLineageFolds({
    sections: folds.sections,
    onToggle: toggleWorktreeLineage,
    keyOf: rowKeyOf,
    reduced
  })
  const { phaseOf: lineagePhaseOf, toggle: toggleLineage } = lineage
  // Indices come from the rows on screen, after Simple's folds have moved them.
  const activeWorktreeScroll = useActiveWorktreeScroll(
    lineage.sections,
    hasRows && !controller.hidden
  )
  const { cancelScrollRetry } = activeWorktreeScroll
  const simplePhase = useCombinedFoldPhase(lineagePhaseOf, inactive.phaseOf)
  const { setActionTarget } = state
  const { openWorktreeSession, setWorktreeUnread, togglePin } = actions
  const canCreate = connState === 'connected' && !isReadOnly
  const { pinnedIds } = state
  // The writes change identity with every catalog read; rows keep one callback so a poll that
  // leaves a row alone doesn't re-render it.
  const rowWrites = useRef({ setWorktreeUnread, togglePin })
  useEffect(() => {
    rowWrites.current = { setWorktreeUnread, togglePin }
  }, [setWorktreeUnread, togglePin])
  const toggleRead = useCallback(
    (row: Worktree) => rowWrites.current.setWorktreeUnread(row, !row.unread),
    []
  )
  const toggleRowPin = useCallback((row: Worktree) => rowWrites.current.togglePin(row), [])
  // Opening a workspace reads its flag, as arriving at it on the desktop does.
  const openRow = useCallback(
    (row: Worktree, paneKey?: string) => {
      openWorktreeSession(
        row,
        paneKey,
        row.unread && !isReadOnly
          ? () => rowWrites.current.setWorktreeUnread(row, false, 'arrival')
          : undefined
      )
    },
    [isReadOnly, openWorktreeSession]
  )
  const readRowAhead = useSessionReadAhead(controller, lineage.sections)
  const statusLive = connState === 'connected'

  const renderSectionHeader = useCallback(
    ({ section }: { section: Section }) => {
      const collapseKey = section.collapseKey ?? section.key
      return (
        bots.header(section, collapsedGroups, pendingCollapseKeys, toggleCollapsed) ?? (
          <SimpleSectionBlock
            section={section}
            first={section.key === folds.sections[0]?.key}
            collapsed={isSearching ? false : collapsedGroups.has(collapseKey)}
            pending={pendingCollapseKeys.has(collapseKey)}
            onToggle={isSearching ? undefined : () => toggleCollapsed(collapseKey)}
          />
        )
      )
    },
    [collapsedGroups, isSearching, pendingCollapseKeys, toggleCollapsed, bots, folds.sections]
  )

  const renderSectionFooter = useCallback(
    ({ section }: { section: Section }) =>
      bots.footer(section, collapsedGroups) ?? (
        <FoldFooter phase={folds.phaseOf(section, 0)} reduced={reduced}>
          {inactive.renderFooter(section)}
        </FoldFooter>
      ),
    [bots, collapsedGroups, inactive, folds, reduced]
  )

  const renderItem = useCallback(
    ({
      item: { row: item, view },
      index,
      section
    }: {
      item: WorkspaceListItem
      index: number
      section: Section
    }) => (
      <FoldRow phase={folds.phaseOf(section, index)} reduced={reduced}>
        <View style={offline && rowStyles.worktreeRowDimmed}>
          {bots.groupRow(item, view, isReadOnly) ??
            (!view.botFacts && !view.botChatLine && !view.botWorkspace ? (
              <FoldRow phase={simplePhase(section, index)} reduced={reduced}>
                <SimpleWorkspaceRow
                  item={item}
                  view={view}
                  status={hasWorktreeAgentState(item) ? getWorktreeDotStatus(item) : null}
                  computer={null}
                  hideProject={groupBy === 'repo' && !view.showProjectName}
                  onBase
                  showChat
                  childrenNeedingYou={childrenNeedingYou.get(getWorktreeRowIdentity(item)) ?? 0}
                  lastChild={isLastLineageChild(section.data, index)}
                  isReadOnly={isReadOnly}
                  unsavedName={unsavedRename(renameDrafts, hostId, item)}
                  onPressIn={readRowAhead}
                  onPress={openRow}
                  onLongPress={item.botHome === true ? undefined : setActionTarget}
                  onToggleLineage={isSearching ? undefined : toggleLineage}
                  swipe={
                    swipeable(item, view)
                      ? {
                          onToggleRead: toggleRead,
                          onTogglePin: toggleRowPin,
                          pinned: isWorktreePinned(item, pinnedIds)
                        }
                      : undefined
                  }
                />
              </FoldRow>
            ) : null) ?? (
              <WorktreeListRow
                item={item}
                view={view}
                isReadOnly={isReadOnly}
                status={hasWorktreeAgentState(item) ? getWorktreeDotStatus(item) : null}
                repoColor={repoLookById.get(item.repoId)?.color ?? DEFAULT_REPO_BADGE_COLOR}
                repoIcon={repoLookById.get(item.repoId)?.icon ?? null}
                hideRepo={groupBy === 'repo' && !view.showProjectName}
                cardDetails={cardDetails}
                agentActivityDisplayMode={agentActivityDisplayMode}
                onPressIn={readRowAhead}
                onPress={openRow}
                onAgentPress={openRow}
                statusLive={statusLive && !view.hostContextHealthLabel}
                // A bot's home goes through the bot's own delete, not the workspace menu.
                onLongPress={item.botHome === true || view.botFacts ? undefined : setActionTarget}
                onToggleLineage={
                  view.botFacts
                    ? // A search lists every bot's matches open.
                      isSearching
                      ? undefined
                      : bots.toggleBot
                    : isSearching
                      ? ignoreSearchToggle
                      : toggleWorktreeLineage
                }
                unsavedName={unsavedRename(renameDrafts, hostId, item)}
                pairedHostId={hostId ?? null}
                // worktree.set resolves git worktrees only, so a folder workspace offers no swipe.
                {...(swipeable(item, view)
                  ? {
                      onToggleRead: toggleRead,
                      onTogglePin: toggleRowPin,
                      pinned: isWorktreePinned(item, pinnedIds)
                    }
                  : {})}
              />
            )}
        </View>
      </FoldRow>
    ),
    [
      folds,
      reduced,
      bots,
      renameDrafts,
      hostId,
      isReadOnly,
      cardDetails,
      toggleRead,
      toggleRowPin,
      pinnedIds,
      repoLookById,
      groupBy,
      agentActivityDisplayMode,
      openRow,
      readRowAhead,
      statusLive,
      setActionTarget,
      isSearching,
      toggleWorktreeLineage,
      offline,
      childrenNeedingYou,
      simplePhase,
      toggleLineage
    ]
  )

  const offlineHelp =
    offline && isComputerOff(connectionVerdict) ? connectionVerdict.detail : undefined
  // Group headers can exist before any row loads; the state then sits under them, not above the title.
  const listState =
    controller.feed?.kind === 'reopen' ? null : (
      <HostWorkspaceListStates
        hostId={hostId}
        connState={connState}
        connectionVerdict={connectionVerdict}
        // A feed-built list is loaded once the feed installs; rows draw before worktree.ps answers.
        worktreesLoaded={rowsLoaded}
        // A feed-built list counts its sections, so collapsed ones and a failing worktree.ps never blank it.
        displayCount={displayCount}
        // The Bots heading shows even with nothing to work in, but a search's match there is a match.
        sectionCount={sections.filter((s) => isSearching || !s.botPreview).length}
        noProjects={state.servedProjectSections?.repos.length === 0}
        onAddProject={
          controller.hostCapabilities.includes(MOBILE_PROJECT_ADMISSION_RUNTIME_CAPABILITY)
            ? actions.openNewWorktreeModal
            : null
        }
        catalogError={state.catalogError}
        search={state.search}
        activeFilterCount={controller.activeFilterCount}
        pausedBotMatches={sectionsResult.pausedBotMatches}
        onShowPausedBots={sectionsResult.showPausedBots}
        bottomInset={showsList ? 0 : Math.max(bottomBarHeight, insets.bottom)}
        onClearSearch={() => state.setSearch('')}
        onReconnect={controller.redial}
        redialing={controller.redialing}
        canCreate={canCreate}
        onClearFilters={settings.clearFilters}
        onRetryLoad={() => void catalog.onRefresh()}
      />
    )

  // The coordinator's Fleet sits right above its Bots, which lead the list.
  const fleetSection = hostId ? (
    <MobileHostFleetSection hostId={hostId} navigate={actions.navigateFromHostList} />
  ) : null
  const listHeader = (
    <HostListHeader
      connState={connState}
      offlineHelp={displayCount > 0 || controller.feed?.kind === 'reopen' ? offlineHelp : undefined}
      linkBanner={chatsHidden}
      onRepair={() => router.push('/pair-scan')}
      serverHosts={state.serverWorkspaces.hosts}
      serverRows={state.serverWorkspaces.worktrees}
      hostName={state.hostName}
      fleetSection={fleetSection}
    />
  )

  return (
    <>
      {showsList ? null : listHeader}

      {controller.feed?.kind === 'reopen' ? (
        <HostWorkspaceListReopen aboveRows={sections.length > 0} />
      ) : showsList ? null : waitsForRows && !answerIsLate ? (
        <HostListSkeleton />
      ) : (
        listState
      )}

      {showsList && (
        <ArrivalFade animate={openedEmpty && reduced === false} style={styles.listArrival}>
          <SectionList
            ref={activeWorktreeScroll.sectionListRef}
            style={activeWorktreeScroll.placing && styles.listPlacing}
            ListHeaderComponent={listHeader}
            ListFooterComponent={listState ?? undefined}
            ListFooterComponentStyle={!hasRows && { flexGrow: 1 }}
            sections={lineage.sections}
            extraData={colorScheme}
            initialNumToRender={16}
            maxToRenderPerBatch={12}
            windowSize={7}
            // Avoid Android blanking clipped subviews inside a display:none embedded sidebar on re-show.
            removeClippedSubviews={Platform.OS === 'android' && !embedded}
            keyExtractor={({ row, view }) => view.sectionListKey ?? getWorktreeRowIdentity(row)}
            stickySectionHeadersEnabled={false}
            // Why: keep the search IME up while tapping clear.
            keyboardShouldPersistTaps="handled"
            {...controller.listHoldProps}
            {...dragDismissesKeyboard(() => {
              cancelScrollRetry()
              controller.listHoldProps.onScrollBeginDrag?.()
            })}
            onScrollToIndexFailed={activeWorktreeScroll.onScrollToIndexFailed}
            contentContainerStyle={[
              styles.list,
              !hasRows && { flexGrow: 1 },
              // Before the bar measures, the safe area still keeps the last row off the home indicator.
              { paddingBottom: Math.max(bottomBarHeight, insets.bottom) + spacing.sm },
              isWideLayout &&
                !embedded && { maxWidth: contentMaxWidth, width: '100%', alignSelf: 'center' }
            ]}
            renderSectionHeader={renderSectionHeader}
            renderSectionFooter={renderSectionFooter}
            // Why (#8498): manual pull-to-refresh forces a fresh snapshot after a stale-cache reconnect.
            refreshControl={
              <RefreshControl
                refreshing={catalog.refreshing}
                onRefresh={catalog.onRefresh}
                tintColor={colors.textSecondary}
                colors={[colors.textSecondary]}
              />
            }
            renderItem={renderItem}
          />
          <ListMoves
            data={isSearching || activeWorktreeScroll.placing ? undefined : lineage.sections}
          />
        </ArrivalFade>
      )}
      <SearchScroll query={state.search} list={activeWorktreeScroll.sectionListRef} />
      {bots.sheets}
    </>
  )
}

const ignoreSearchToggle = (): void => {}

const rowKeyOf = ({ row, view }: WorkspaceListItem): string =>
  view.sectionListKey ?? getWorktreeRowIdentity(row)
