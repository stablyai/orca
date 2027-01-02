import { useCallback, useMemo, type ReactElement } from 'react'
import { Animated, type RefreshControlProps, type StyleProp, type ViewStyle } from 'react-native'
import { closeSwipedRow } from '../../components/list/SwipeRowActions'
import { ListMoves } from '../../components/motion/ListMoves'
import { DEFAULT_REPO_BADGE_COLOR } from '../../../../src/shared/repository/appearance/repo-badge-color'
import { getWorktreeCardDetails } from '../../../../src/shared/worktree/row-display/card-properties'
import { useRepoLookById } from '../../host-screen/catalog/host-repo-looks'
import { hostScreenStylesSheet } from '../../host-screen/host-screen-styles'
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
import type { OrderHoldProps } from '../tabs/use-list-order-hold'
import type { MobileLineageScope } from '../../worktree/agent-lineage/mobile-workspace-lineage'
import { useSimpleWorkspaceList } from '../list-style/use-simple-workspace-list'
import { dragDismissesKeyboard } from '../../platform/keyboard/drag-dismisses-keyboard'

/** The desktop list's sections in Simple rows, over every shown computer's workspaces. */
export function MobileHomeWorkspaceList(props: {
  sections: readonly Section[]
  repoById: ReadonlyMap<string, SectionRepo>
  view: MobileViewState
  collapsedGroups: ReadonlySet<string>
  searching: boolean
  /** Group by › Computer: headers name computers, not repos. */
  byComputer: boolean
  /** The paired computer a row came from: two computers may list the same workspace id. */
  computerOf: (row: Worktree) => string | undefined
  tabTitle: MobileHomeTabTitleState
  holdProps: OrderHoldProps
  onOpen: (row: Worktree, computerId?: string, paneKey?: string) => void
  onOpenMenu: (row: Worktree, computerId?: string) => void
  onDelete: (row: Worktree, computerId?: string) => void
  onToggleCollapsed: (key: string) => void
  onToggleLineage: (item: WorkspaceListItem) => void
  empty: ReactElement | null
  refreshControl: ReactElement<RefreshControlProps>
  contentContainerStyle: StyleProp<ViewStyle>
  /** Every listed row, for a parent's children line. */
  allRows: readonly Worktree[]
  lineageScopeOf: (row: Worktree) => MobileLineageScope | undefined
  /** The computer a Simple row names; null when the list spans only one. */
  computerTitle: (row: Worktree) => string | null
  /** Its computer isn't answering: the row is as last read, and only opens. */
  isAway: (row: Worktree) => boolean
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
  const { computerOf, isAway } = props
  const openBotRow = useCallback(
    (row: Worktree, paneKey?: string) => onOpen(row, computerOf(row), paneKey),
    [onOpen, computerOf]
  )
  // Bot rows keep the desktop card's drawing.
  const renderBotItem = useCallback(
    ({ item: { row, view: rowView } }: { item: WorkspaceListItem }) => (
      <WorktreeListRow
        item={row}
        view={isAway(row) ? { ...rowView, dimmed: true } : rowView}
        isReadOnly={false}
        pairedHostId={computerOf(row)}
        status={!isAway(row) && hasWorktreeAgentState(row) ? getWorktreeDotStatus(row) : null}
        repoColor={
          repoLookById.get(homeRepoKey(computerOf(row) ?? '', row.repoId))?.color ??
          DEFAULT_REPO_BADGE_COLOR
        }
        repoIcon={repoLookById.get(homeRepoKey(computerOf(row) ?? '', row.repoId))?.icon ?? null}
        hideRepo={groupByRepo && !rowView.showProjectName}
        cardDetails={cardDetails}
        agentActivityDisplayMode={view.agentActivityDisplayMode}
        onPress={openBotRow}
        onAgentPress={openBotRow}
        statusLive={!isAway(row)}
        onToggleLineage={searching ? ignoreToggle : onToggleLineage}
      />
    ),
    [
      repoLookById,
      computerOf,
      isAway,
      groupByRepo,
      cardDetails,
      view.agentActivityDisplayMode,
      openBotRow,
      searching,
      onToggleLineage
    ]
  )
  const simpleList = useSimpleWorkspaceList({
    sections: props.sections,
    allRows: props.allRows,
    lineageScopeOf: props.lineageScopeOf,
    collapsedGroups,
    searching,
    computerOf,
    computerTitle: props.computerTitle,
    isAway: props.isAway,
    groupByRepo,
    onOpen,
    onOpenMenu: props.onOpenMenu,
    onDelete: props.onDelete,
    onToggleCollapsed,
    onToggleLineage,
    renderBotItem
  })
  return (
    <>
      <Animated.SectionList<WorkspaceListItem, Section>
        {...props.tabTitle.scrollProps}
        {...props.holdProps}
        sections={simpleList.sections}
        extraData={colorScheme}
        // An opening project adds 16 rows at once; what sits under it must stay mounted or it blinks.
        initialNumToRender={22}
        maxToRenderPerBatch={12}
        windowSize={7}
        // Avoid Android blanking clipped subviews inside a display:none tab pane on re-show.
        removeClippedSubviews={false}
        keyExtractor={({ row, view: rowView }) =>
          `${props.computerOf(row) ?? ''}\u0000${rowView.sectionListKey ?? getWorktreeRowIdentity(row)}`
        }
        stickySectionHeadersEnabled={false}
        keyboardShouldPersistTaps="handled"
        {...dragDismissesKeyboard(() => {
          closeSwipedRow()
          props.holdProps.onScrollBeginDrag?.()
        })}
        renderSectionHeader={simpleList.renderSectionHeader}
        renderSectionFooter={simpleList.renderSectionFooter}
        ListEmptyComponent={props.empty ?? undefined}
        refreshControl={props.refreshControl}
        contentContainerStyle={[styles.list, props.contentContainerStyle]}
        renderItem={simpleList.renderItem}
      />
      <ListMoves data={searching ? undefined : simpleList.sections} />
    </>
  )
}

const ignoreToggle = (): void => {}
