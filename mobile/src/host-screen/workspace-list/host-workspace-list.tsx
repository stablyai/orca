import { useCallback, useEffect, useMemo, useRef, type ReactElement } from 'react'
import { AccessibilityInfo, Animated, Platform, RefreshControl, View } from 'react-native'
import { isBotsListRow, useMobileBotsListParts } from '../../bots/use-mobile-bots-list-parts'
import { TransientToast } from '../../components/feedback/TransientToast'
import { DesktopLinkPairingBanner } from '../../components/host-connection/DesktopLinkPairingBanner'
import { useOptionalHostProtocolGates } from '../../components/host-connection/host-protocol-gates-context'
import { isConnectionOutage } from '../../transport/connection/connection-health'
import type { CollapsingTitle } from '../../components/nav-bar/PageTitle'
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
import { useSlowPendingKeys } from './use-slow-pending-keys'
import { useDefaultBranchNotice } from './default-branch-notice'
import { DefaultBranchNoticeRow } from './DefaultBranchNoticeRow'
import { FoldRow, useHostListFolds } from './host-list-fold'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { useHostMutationDrafts } from '../../query/host-mutation-drafts'
import { workspaceRenameDraftKey } from '../workspace-actions/workspace-rename-sheet'
import type { HostScreenController } from '../use-host-screen-controller'
import { isWorktreePinned } from '../../worktree/workspace-list/workspace-list-sections'
import { folderIdOfSelector } from '../../../../src/shared/workspace/identity/workspace-scope'
import { useThemedStyles } from '../../theme/themed-styles'

export function HostWorkspaceList({
  controller,
  bottomBarHeight,
  pageTitle
}: {
  controller: HostScreenController
  /** The bottom bar floats over the list's end; rows pad by it so the last one stays reachable. */
  bottomBarHeight: number
  /** The host name at the top of the list, folding into the bar as it scrolls. */
  pageTitle?: { element: ReactElement; collapsing: CollapsingTitle }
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
    noticeParam,
    routeNotice,
    router,
    sectionsResult,
    setDismissedNotice,
    settings,
    state
  } = controller
  const { rawSections, sections, repoById } = sectionsResult
  const chatsHidden = useOptionalHostProtocolGates()?.agentSessionsHidden === true
  const bots = useMobileBotsListParts(controller)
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
  // Notices and action errors are one-line toasts, not banners stacked over the title. A sheet
  // over the list would hide one, so it shows once the sheets close, then clears itself.
  const { actionError, serverNotice, setActionError, setServerNotice } = state
  const sheetOpen =
    state.showWorkspaceOptions || state.actionTarget !== null || state.showNewWorktree
  const notice = sheetOpen ? null : actionError || serverNotice || routeNotice || null
  // Keyed to the notice alone, so other updates to the page don't restart its three seconds.
  useEffect(() => {
    if (!notice) {
      return
    }
    AccessibilityInfo.announceForAccessibility(notice)
    const timer = setTimeout(() => {
      if (actionError) {
        setActionError('')
      } else if (serverNotice) {
        setServerNotice(null)
      } else {
        setDismissedNotice(noticeParam ?? null)
      }
    }, NOTICE_TOAST_MS)
    return () => clearTimeout(timer)
  }, [
    notice,
    actionError,
    serverNotice,
    setActionError,
    setServerNotice,
    noticeParam,
    setDismissedNotice
  ])
  const { setFilter, markDefaultBranchNoticeSeen } = settings
  const setDefaultBranchHidden = useCallback(
    (hidden: boolean) => setFilter('hideDefaultBranchWorkspace', hidden),
    [setFilter]
  )
  const defaultBranchNotice = useDefaultBranchNotice({
    connected: connState === 'connected',
    view: state.view,
    hiddenDefaultBranchRows: sectionsResult.hiddenDefaultBranchRows,
    setHidden: setDefaultBranchHidden,
    markSeen: markDefaultBranchNoticeSeen
  })
  const renameDrafts = useHostMutationDrafts()
  const resetTitle = pageTitle?.collapsing.reset
  useEffect(() => {
    if (!hasRows) {
      resetTitle?.()
    }
  }, [hasRows, resetTitle])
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
  const { groupBy, agentActivityDisplayMode } = state.view
  const { toggleCollapsed: saveCollapsed, toggleWorktreeLineage } = settings
  const reduced = useReduceMotion()
  const folds = useHostListFolds({
    sections,
    collapsedGroups,
    toggleCollapsed: saveCollapsed,
    reduced
  })
  const toggleCollapsed = folds.toggle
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
      return (
        bots.header(section, collapsedGroups, pendingCollapseKeys, toggleCollapsed) ?? (
          <HostSectionHeader
            title={section.title}
            icon={section.icon}
            isProjectGroup={section.isProjectGroup}
            projectGroupDepth={section.projectGroupDepth}
            pendingCreations={section.pendingCreations}
            collapseKey={collapseKey}
            collapsed={collapsedGroups.has(collapseKey)}
            count={section.count ?? sectionCounts.get(section.key) ?? 0}
            pending={pendingCollapseKeys.has(collapseKey)}
            groupByRepo={groupBy === 'repo'}
            repoLook={groupBy === 'repo' && section.repo ? repoLookById.get(section.repo.id) : null}
            onToggle={toggleCollapsed}
          />
        )
      )
    },
    [
      collapsedGroups,
      sectionCounts,
      pendingCollapseKeys,
      groupBy,
      repoLookById,
      toggleCollapsed,
      bots
    ]
  )

  const renderSectionFooter = useCallback(
    ({ section }: { section: Section }) => bots.footer(section, collapsedGroups),
    [bots, collapsedGroups]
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
          {bots.groupRow(item, view, isReadOnly) ?? (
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
              onToggleLineage={toggleWorktreeLineage}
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
      toggleWorktreeLineage,
      offline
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

  // A per-connection fact, not a transient notice: mounted under the title only when shown, with no animation owners.
  const desktopLinkBanner =
    chatsHidden && connState === 'connected' ? (
      <DesktopLinkPairingBanner onRepair={() => router.push('/pair-scan')} />
    ) : null
  // The default-branch notice sits under the header and scrolls with the list.
  const listHeader =
    desktopLinkBanner || defaultBranchNotice ? (
      <>
        {pageTitle?.element}
        {desktopLinkBanner}
        {defaultBranchNotice ? <DefaultBranchNoticeRow notice={defaultBranchNotice} /> : null}
      </>
    ) : (
      pageTitle?.element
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
        <Animated.SectionList
          ref={activeWorktreeScroll.sectionListRef}
          ListHeaderComponent={listHeader}
          ListFooterComponent={listState ?? undefined}
          onScroll={pageTitle?.collapsing.onScroll}
          {...pageTitle?.collapsing.touchHandlers}
          scrollEventThrottle={16}
          sections={folds.sections}
          extraData={colorScheme}
          initialNumToRender={16}
          maxToRenderPerBatch={12}
          windowSize={7}
          removeClippedSubviews={Platform.OS === 'android'}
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
          ItemSeparatorComponent={ListSeparator}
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
      {bots.sheets}
      <TransientToast message={notice} bottomInset={bottomBarHeight} />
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

// As long as the app's other transient toasts stay up.
const NOTICE_TOAST_MS = 3_000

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
