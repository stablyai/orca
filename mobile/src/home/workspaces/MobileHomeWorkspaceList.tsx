import { useCallback, useMemo, type ReactElement } from 'react'
import {
  Animated,
  Platform,
  View,
  type RefreshControlProps,
  type StyleProp,
  type ViewStyle
} from 'react-native'
import { DEFAULT_REPO_BADGE_COLOR } from '../../../../src/shared/repository/appearance/repo-badge-color'
import { getWorktreeCardDetails } from '../../../../src/shared/worktree/row-display/card-properties'
import { useRepoLookById } from '../../host-screen/catalog/host-repo-looks'
import { hostScreenStylesSheet } from '../../host-screen/host-screen-styles'
import { HostSectionHeader } from '../../host-screen/workspace-list/host-section-header'
import { useMobileColorScheme } from '../../theme/use-mobile-color-scheme'
import { useThemedStyles } from '../../theme/themed-styles'
import { getWorktreeRowIdentity } from '../../worktree/row-presentation/worktree-host-row-identity'
import { WorktreeListRow } from '../../worktree/row-presentation/WorktreeListRow'
import {
  getWorktreeDotStatus,
  hasWorktreeAgentState
} from '../../worktree/workspace-list/workspace-list-ordering'
import type {
  Section,
  SectionRepo,
  WorkspaceListItem,
  Worktree
} from '../../worktree/workspace-list/workspace-list-types'
import type { MobileViewState } from '../../worktree/workspace-list/workspace-view-settings'
import { homeRepoKey } from './use-home-repo-catalogs'
import type { MobileHomeTabTitleState } from '../tabs/MobileHomeTabHeader'
import { useSimpleWorkspaceList } from '../list-style/use-simple-workspace-list'

/** The desktop list's sections, headers and rows, over every shown computer's workspaces. */
export function MobileHomeWorkspaceList(props: {
  sections: readonly Section[]
  rawSections: readonly Section[]
  repoById: ReadonlyMap<string, SectionRepo>
  view: MobileViewState
  collapsedGroups: ReadonlySet<string>
  searching: boolean
  /** Group by › Computer: headers name computers, not repos. */
  byComputer: boolean
  /** The paired computer a row came from: two computers may list the same workspace id. */
  computerOf: (row: Worktree) => string | undefined
  tabTitle: MobileHomeTabTitleState
  onOpen: (row: Worktree, paneKey?: string) => void
  onToggleCollapsed: (key: string) => void
  onToggleLineage: (item: WorkspaceListItem) => void
  empty: ReactElement | null
  refreshControl: ReactElement<RefreshControlProps>
  contentContainerStyle: StyleProp<ViewStyle>
  /** One-line rows; Classic keeps the desktop card's shape. */
  simple: boolean
  /** Every listed row, for a parent's children line. */
  allRows: readonly Worktree[]
  /** The computer a Simple row names; null when the list spans only one. */
  computerTitle: (row: Worktree) => string | null
}) {
  const styles = useThemedStyles(hostScreenStylesSheet)
  const colorScheme = useMobileColorScheme()
  const repoLookById = useRepoLookById(props.repoById)
  const { view, collapsedGroups, searching, onOpen, onToggleCollapsed, onToggleLineage } = props
  const groupByRepo = !props.byComputer && view.groupBy === 'repo'
  const cardDetails = useMemo(
    () =>
      getWorktreeCardDetails(view.worktreeCardProperties, {
        compactWorktreeCards: view.compactWorktreeCards,
        newCardStyle: view.newCardStyle
      }),
    [view.worktreeCardProperties, view.compactWorktreeCards, view.newCardStyle]
  )
  const sectionCounts = useMemo(
    () => new Map(props.rawSections.map((section) => [section.key, section.data.length])),
    [props.rawSections]
  )
  const renderSectionHeader = useCallback(
    ({ section }: { section: Section }) => {
      const collapseKey = section.collapseKey ?? section.key
      return (
        <HostSectionHeader
          title={section.title}
          icon={section.icon}
          isProjectGroup={section.isProjectGroup}
          projectGroupDepth={section.projectGroupDepth}
          pendingCreations={section.pendingCreations}
          collapseKey={collapseKey}
          collapsed={searching ? false : collapsedGroups.has(collapseKey)}
          count={section.count ?? sectionCounts.get(section.key) ?? 0}
          pending={false}
          groupByRepo={groupByRepo}
          repoLook={groupByRepo && section.repo ? repoLookById.get(section.repo.id) : null}
          onToggle={searching ? ignoreToggle : onToggleCollapsed}
        />
      )
    },
    [collapsedGroups, searching, sectionCounts, groupByRepo, repoLookById, onToggleCollapsed]
  )
  const openRow = useCallback((row: Worktree) => onOpen(row), [onOpen])
  const { computerOf } = props
  const renderItem = useCallback(
    ({ item: { row, view: rowView } }: { item: WorkspaceListItem }) => (
      <WorktreeListRow
        item={row}
        view={rowView}
        isReadOnly={false}
        status={hasWorktreeAgentState(row) ? getWorktreeDotStatus(row) : null}
        repoColor={
          repoLookById.get(homeRepoKey(computerOf(row) ?? '', row.repoId))?.color ??
          DEFAULT_REPO_BADGE_COLOR
        }
        repoIcon={repoLookById.get(homeRepoKey(computerOf(row) ?? '', row.repoId))?.icon ?? null}
        hideRepo={groupByRepo && !rowView.showProjectName}
        cardDetails={cardDetails}
        agentActivityDisplayMode={view.agentActivityDisplayMode}
        onPress={openRow}
        onAgentPress={onOpen}
        statusLive
        onToggleLineage={searching ? ignoreToggle : onToggleLineage}
      />
    ),
    [
      repoLookById,
      computerOf,
      groupByRepo,
      cardDetails,
      view.agentActivityDisplayMode,
      openRow,
      onOpen,
      searching,
      onToggleLineage
    ]
  )
  const simpleList = useSimpleWorkspaceList({
    sections: props.sections,
    allRows: props.allRows,
    collapsedGroups,
    searching,
    computerOf,
    computerTitle: props.computerTitle,
    groupByRepo,
    onOpen: openRow,
    onToggleCollapsed,
    onToggleLineage,
    renderBotItem: renderItem
  })
  const { simple } = props
  return (
    <Animated.SectionList<WorkspaceListItem, Section>
      {...props.tabTitle.scrollProps}
      sections={simple ? simpleList.sections : props.sections}
      extraData={colorScheme}
      initialNumToRender={16}
      maxToRenderPerBatch={12}
      windowSize={7}
      // Avoid Android blanking clipped subviews inside a display:none tab pane on re-show.
      removeClippedSubviews={false}
      keyExtractor={({ row, view: rowView }) =>
        `${props.computerOf(row) ?? ''}\u0000${rowView.sectionListKey ?? getWorktreeRowIdentity(row)}`
      }
      stickySectionHeadersEnabled={false}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode={Platform.OS === 'web' ? 'none' : 'on-drag'}
      renderSectionHeader={simple ? simpleList.renderSectionHeader : renderSectionHeader}
      renderSectionFooter={simple ? simpleList.renderSectionFooter : undefined}
      ItemSeparatorComponent={simple ? undefined : ListSeparator}
      ListEmptyComponent={props.empty ?? undefined}
      refreshControl={props.refreshControl}
      contentContainerStyle={[styles.list, props.contentContainerStyle]}
      renderItem={simple ? simpleList.renderItem : renderItem}
    />
  )
}

const ignoreToggle = (): void => {}

function ListSeparator() {
  const styles = useThemedStyles(hostScreenStylesSheet)
  return <View style={styles.separator} />
}
