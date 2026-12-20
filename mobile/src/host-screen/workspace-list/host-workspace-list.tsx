import { useCallback, useEffect, useMemo, useRef } from 'react'
import { Platform, RefreshControl, SectionList, View } from 'react-native'
import { isBotsListRow, useMobileBotsListParts } from '../../bots/use-mobile-bots-list-parts'
import type { MobileBotGroupEditor } from '../../bots/use-mobile-bot-group-editor'
import { useOptionalHostProtocolGates } from '../../components/host-connection/host-protocol-gates-context'
import { isConnectionOutage } from '../../transport/connection/connection-health'
import { WorktreeListRow } from '../../worktree/row-presentation/WorktreeListRow'
import { worktreeListRowStylesSheet as rowStylesSheet } from '../../worktree/row-presentation/worktree-list-row-styles'
import { spacing } from '../../theme/mobile-theme'
import { useMobileColorScheme, useMobileColors } from '../../theme/use-mobile-color-scheme'
import { getWorktreeRowIdentity } from '../../worktree/row-presentation/worktree-host-row-identity'
import {
  HostWorkspaceListReopen,
  HostWorkspaceListStates
} from '../../worktree/execution-hosts/host-workspace-list-states'
import {
  getWorktreeDotStatus,
  hasWorktreeAgentState
} from '../../worktree/workspace-list/workspace-list-ordering'
import type {
  Section,
  WorkspaceListItem,
  Worktree
} from '../../worktree/workspace-list/workspace-list-types'
import { DEFAULT_REPO_BADGE_COLOR } from '../../../../src/shared/repository/appearance/repo-badge-color'
import { getWorktreeCardDetails } from '../../../../src/shared/worktree/row-display/card-properties'
import { hostScreenStylesSheet as stylesSheet } from '../host-screen-styles'
import { useRepoLookById } from '../catalog/host-repo-looks'
import { HostSectionHeader } from './host-section-header'
import { HostListHeader } from './host-list-header'
import { useSlowPendingKeys } from './use-slow-pending-keys'
import { FoldRow, useHostListFolds } from './host-list-fold'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { useHostMutationDrafts } from '../../query/host-mutation-drafts'
import { workspaceRenameDraftKey } from '../workspace-actions/workspace-rename-sheet'
import type { HostScreenController } from '../use-host-screen-controller'
import { isWorktreePinned } from '../../worktree/workspace-list/workspace-list-sections'
import { folderIdOfSelector } from '../../../../src/shared/workspace/identity/workspace-scope'
import { useThemedStyles } from '../../theme/themed-styles'
import { useHomeListSimple } from '../../home/list-style/home-list-style'
import { SimpleSectionBlock } from '../../home/list-style/SimpleSectionHeading'
import { SimpleWorkspaceRow } from '../../home/list-style/SimpleWorkspaceRow'
import { isLastLineageChild } from '../../home/list-style/simple-workspace-fold'
import {
  useChildrenNeedingYou,
  useCombinedFoldPhase,
  useInactiveFolds
} from '../../home/list-style/use-simple-workspace-parts'
import { useLineageFolds } from '../../home/list-style/use-lineage-folds'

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
    activeWorktreeScroll,
    catalog,
    connState,
    contentMaxWidth,
    displayWorktrees,
    embedded,
    forceReconnectHost,
    hostId,
    insets,
    isReadOnly,
    isWideLayout,
    router,
    sectionsResult,
    settings,
    state
  } = controller
  const { rawSections, sections, repoById } = sectionsResult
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
  const hasRows = sections.length > 0 && !refused
  // Offline, the rows stay readable from the last read, quieter than live ones.
  const offline = isConnectionOutage(controller.connectionVerdict)
  const renameDrafts = useHostMutationDrafts()
  const repoLookById = useRepoLookById(repoById)
  const { worktreeCardProperties, compactWorktreeCards, newCardStyle } = state.view
  const cardDetails = useMemo(
    () => getWorktreeCardDetails(worktreeCardProperties, { compactWorktreeCards, newCardStyle }),
    [worktreeCardProperties, compactWorktreeCards, newCardStyle]
  )
  const sectionCounts = useMemo(
    () => new Map(rawSections.map((section) => [section.key, section.data.length])),
    [rawSections]
  )
  const { collapsedGroups } = controller
  const isSearching = state.search.trim().length > 0
  const { groupBy, agentActivityDisplayMode } = state.view
  const { toggleCollapsed: saveCollapsed, toggleWorktreeLineage } = settings
  const reduced = useReduceMotion()
  const simple = useHomeListSimple()
  const inactive = useInactiveFolds(sections, simple && !isSearching)
  const childrenNeedingYou = useChildrenNeedingYou(displayWorktrees, parentIdOf)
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
  const statusLive = connState === 'connected'

  const renderSectionHeader = useCallback(
    ({ section }: { section: Section }) => {
      const collapseKey = section.collapseKey ?? section.key
      const simpleHeader = simple ? (
        <SimpleSectionBlock
          section={section}
          first={section.key === folds.sections[0]?.key}
          collapsed={isSearching ? false : collapsedGroups.has(collapseKey)}
          pending={pendingCollapseKeys.has(collapseKey)}
          onToggle={isSearching ? undefined : () => toggleCollapsed(collapseKey)}
        />
      ) : null
      return (
        bots.header(section, collapsedGroups, pendingCollapseKeys, toggleCollapsed) ??
        simpleHeader ?? (
          <HostSectionHeader
            title={section.title}
            icon={section.icon}
            isProjectGroup={section.isProjectGroup}
            projectGroupDepth={section.projectGroupDepth}
            pendingCreations={section.pendingCreations}
            collapseKey={collapseKey}
            collapsed={isSearching ? false : collapsedGroups.has(collapseKey)}
            count={section.count ?? sectionCounts.get(section.key) ?? 0}
            pending={pendingCollapseKeys.has(collapseKey)}
            groupByRepo={groupBy === 'repo'}
            repoLook={groupBy === 'repo' && section.repo ? repoLookById.get(section.repo.id) : null}
            onToggle={isSearching ? ignoreSearchToggle : toggleCollapsed}
          />
        )
      )
    },
    [
      collapsedGroups,
      isSearching,
      sectionCounts,
      pendingCollapseKeys,
      groupBy,
      repoLookById,
      toggleCollapsed,
      bots,
      simple,
      folds.sections
    ]
  )

  const renderSectionFooter = useCallback(
    ({ section }: { section: Section }) =>
      bots.footer(section, collapsedGroups) ?? (simple ? inactive.renderFooter(section) : null),
    [bots, collapsedGroups, simple, inactive]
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
            (simple && !view.botFacts && !view.botChatLine && !view.botWorkspace ? (
              <FoldRow phase={simplePhase(section, index)} reduced={reduced}>
                <SimpleWorkspaceRow
                  item={item}
                  view={view}
                  status={hasWorktreeAgentState(item) ? getWorktreeDotStatus(item) : null}
                  computer={null}
                  onBase
                  showChat
                  childrenNeedingYou={childrenNeedingYou.get(item.worktreeId) ?? 0}
                  lastChild={isLastLineageChild(section.data, index)}
                  isReadOnly={isReadOnly}
                  unsavedName={unsavedRename(renameDrafts, hostId, item)}
                  onPress={openWorktreeSession}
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
                onPress={openWorktreeSession}
                onAgentPress={openWorktreeSession}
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
      openWorktreeSession,
      statusLive,
      setActionTarget,
      isSearching,
      toggleWorktreeLineage,
      offline,
      simple,
      childrenNeedingYou,
      simplePhase,
      toggleLineage
    ]
  )

  // Group headers can exist before any row loads; the state then sits under them, not above the title.
  const listState =
    controller.feed?.kind === 'reopen' ? null : (
      <HostWorkspaceListStates
        connState={connState}
        connectionVerdict={controller.connectionVerdict}
        // A feed-built list is loaded once the feed installs; rows draw before worktree.ps answers.
        worktreesLoaded={controller.feed ? controller.feed.kind === 'ready' : state.worktreesLoaded}
        // A feed-built list counts its sections, so collapsed ones and a failing worktree.ps never blank it.
        displayCount={controller.feed ? sections.length : displayWorktrees.length}
        sectionCount={sections.length}
        catalogError={state.catalogError}
        search={state.search}
        activeFilterCount={controller.activeFilterCount}
        pausedBotMatches={sectionsResult.pausedBotMatches}
        onShowPausedBots={sectionsResult.showPausedBots}
        bottomInset={hasRows ? 0 : Math.max(bottomBarHeight, insets.bottom)}
        onClearSearch={() => state.setSearch('')}
        onReconnect={controller.reconnect}
        // A refusal's Retry rebuilds the client; a page's nudge can't clear one.
        onRetryPairing={hostId && forceReconnectHost ? () => void forceReconnectHost(hostId) : null}
        canCreate={canCreate}
        onClearFilters={settings.clearFilters}
        onRetryLoad={() => void catalog.onRefresh()}
        onRepair={() => router.push('/pair-scan')}
      />
    )

  const listHeader = (
    <HostListHeader
      connState={connState}
      linkBanner={chatsHidden}
      onRepair={() => router.push('/pair-scan')}
      serverHosts={state.serverWorkspaces.hosts}
      serverRows={state.serverWorkspaces.worktrees}
      hostName={state.hostName}
    />
  )

  return (
    <>
      {hasRows ? null : listHeader}

      {controller.feed?.kind === 'reopen' ? (
        <HostWorkspaceListReopen aboveRows={sections.length > 0} />
      ) : hasRows ? null : (
        listState
      )}

      {hasRows && (
        <SectionList
          ref={activeWorktreeScroll.sectionListRef}
          ListHeaderComponent={listHeader}
          ListFooterComponent={listState ?? undefined}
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
          // React Native Web dismisses on-drag for any scroll, including one caused by narrowing search.
          keyboardDismissMode={Platform.OS === 'web' ? 'none' : 'on-drag'}
          onScrollToIndexFailed={activeWorktreeScroll.onScrollToIndexFailed}
          contentContainerStyle={[
            styles.list,
            // Before the bar measures, the safe area still keeps the last row off the home indicator.
            { paddingBottom: Math.max(bottomBarHeight, insets.bottom) + spacing.sm },
            isWideLayout &&
              !embedded && { maxWidth: contentMaxWidth, width: '100%', alignSelf: 'center' }
          ]}
          renderSectionHeader={renderSectionHeader}
          renderSectionFooter={renderSectionFooter}
          ItemSeparatorComponent={simple ? undefined : ListSeparator}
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
      )}
    </>
  )
}

function swipeable(row: Worktree, view: WorkspaceListItem['view']): boolean {
  return (
    folderIdOfSelector(row.worktreeId) === undefined &&
    row.botHome !== true &&
    !view.botWorkspace &&
    !view.botFacts
  )
}

const ignoreSearchToggle = (): void => {}

const rowKeyOf = ({ row, view }: WorkspaceListItem): string =>
  view.sectionListKey ?? getWorktreeRowIdentity(row)

// A desktop's own list carries wire ids, so a child names its parent directly.
const parentIdOf = (child: Worktree): string | null => child.parentWorktreeId ?? null

// The row keeps its real name; a rename the desktop never took is shown under it.
function unsavedRename(
  drafts: ReadonlyMap<string, string>,
  hostId: string | undefined,
  row: Worktree
): string | undefined {
  const draft = hostId ? drafts.get(workspaceRenameDraftKey(hostId, row)) : undefined
  return draft?.trim() && draft !== row.displayName ? draft : undefined
}

function ListSeparator({ leadingItem }: { leadingItem?: WorkspaceListItem }) {
  const styles = useThemedStyles(stylesSheet)
  // A separator keeps the neighbours it mounted with, so the Bots list draws its own dividers.
  return isBotsListRow(leadingItem?.view) ? null : <View style={styles.separator} />
}
