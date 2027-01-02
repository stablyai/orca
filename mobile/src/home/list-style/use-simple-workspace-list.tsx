import { useCallback, type ReactElement } from 'react'
import { View } from 'react-native'
import { RowBoundary } from '../../components/feedback/RowBoundary'
import { FoldFooter, FoldRow } from '../../components/list/section-fold'
import { useHostListFolds } from '../../host-screen/workspace-list/host-list-fold'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import type { MobileLineageScope } from '../../worktree/agent-lineage/mobile-workspace-lineage'
import { projectGroupHeaderIndent } from '../../worktree/project-sections/project-group-indent'
import { getWorktreeRowIdentity } from '../../worktree/row-presentation/worktree-host-row-identity'
import {
  getWorktreeDotStatus,
  hasWorktreeAgentState
} from '../../worktree/workspace-list/workspace-list-ordering'
import type {
  Section,
  WorkspaceListItem,
  Worktree
} from '../../worktree/workspace-list/workspace-list-types'
import { SimpleSectionBlock } from './SimpleSectionHeading'
import { SimpleWorkspaceRow } from './SimpleWorkspaceRow'
import { isLastLineageChild } from './simple-workspace-fold'
import { useLineageFolds } from './use-lineage-folds'
import {
  useChildrenNeedingYou,
  useCombinedFoldPhase,
  useInactiveFolds
} from './use-simple-workspace-parts'

const childKey = (computer: string | undefined, worktreeId: string) =>
  `${computer ?? ''}\u0000${worktreeId}`

// Home scopes listed rows' ids with their computer ("id\0host"); the rows it draws carry the wire id.
function unscoped(id: string, computer: string | undefined): string {
  const suffix = `\u0000${computer ?? ''}`
  return computer && id.endsWith(suffix) ? id.slice(0, -suffix.length) : id
}

// Keep the swipe area, pressed background and child rail in the same column as the heading.
function indentProjectContent(section: Section, content: ReactElement | null) {
  const paddingLeft = projectGroupHeaderIndent(section.projectGroupDepth)
  return paddingLeft && content ? <View style={{ paddingLeft }}>{content}</View> : content
}

/** Home's Workspaces in Simple rows: project headings, one-line rows, and older rows folded. */
export function useSimpleWorkspaceList(props: {
  sections: readonly Section[]
  allRows: readonly Worktree[]
  lineageScopeOf: (row: Worktree) => MobileLineageScope | undefined
  collapsedGroups: ReadonlySet<string>
  searching: boolean
  computerOf: (row: Worktree) => string | undefined
  computerTitle: (row: Worktree) => string | null
  /** Its computer isn't answering: dimmed, with no state, menu or swipe. */
  isAway: (row: Worktree) => boolean
  /** Project headings already name each row's project, except a child from another one. */
  groupByRepo: boolean
  onOpen: (row: Worktree, computerId?: string) => void
  onOpenMenu: (row: Worktree, computerId?: string) => void
  onDelete: (row: Worktree, computerId?: string) => void
  onToggleCollapsed: (key: string) => void
  onToggleLineage: (item: WorkspaceListItem) => void
  /** Bot rows keep their own drawing. */
  renderBotItem: (info: { item: WorkspaceListItem }) => ReactElement
}) {
  const { searching, collapsedGroups, computerOf } = props
  const reduced = useReduceMotion()
  const keyOf = useCallback(
    (item: WorkspaceListItem) =>
      childKey(computerOf(item.row), item.view.sectionListKey ?? getWorktreeRowIdentity(item.row)),
    [computerOf]
  )
  // Listed rows carry scoped ids, drawn rows wire ids; both key to the same computer, host and workspace.
  const attentionKeyOf = useCallback(
    (row: Worktree) => {
      const computer = computerOf(row)
      return `${childKey(computer, unscoped(row.worktreeId, computer))}\u0000${row.hostId ?? ''}`
    },
    [computerOf]
  )
  const childrenNeedingYou = useChildrenNeedingYou(
    props.allRows,
    attentionKeyOf,
    props.lineageScopeOf
  )
  const holdsAttention = useCallback(
    ({ row }: WorkspaceListItem) => (childrenNeedingYou.get(attentionKeyOf(row)) ?? 0) > 0,
    [childrenNeedingYou, attentionKeyOf]
  )
  const inactive = useInactiveFolds(props.sections, !searching, holdsAttention, reduced)
  const folds = useHostListFolds({
    sections: inactive.sections,
    collapsedGroups,
    toggleCollapsed: props.onToggleCollapsed,
    reduced
  })
  const { toggle: toggleCollapsed, phaseOf: sectionPhaseOf } = folds
  const lineage = useLineageFolds({
    sections: folds.sections,
    onToggle: props.onToggleLineage,
    keyOf,
    reduced
  })
  const firstKey = lineage.sections[0]?.key

  const renderSectionHeader = useCallback(
    ({ section }: { section: Section }) => {
      const collapseKey = section.collapseKey ?? section.key
      return (
        <SimpleSectionBlock
          section={section}
          first={section.key === firstKey}
          collapsed={searching ? false : collapsedGroups.has(collapseKey)}
          onToggle={searching ? undefined : () => toggleCollapsed(collapseKey)}
        />
      )
    },
    [collapsedGroups, searching, toggleCollapsed, firstKey]
  )

  const { renderFooter } = inactive
  const renderSectionFooter = useCallback(
    ({ section }: { section: Section }) => (
      <FoldFooter phase={sectionPhaseOf(section, 0)} reduced={reduced}>
        {indentProjectContent(section, renderFooter(section))}
      </FoldFooter>
    ),
    [renderFooter, sectionPhaseOf, reduced]
  )

  const { computerTitle, isAway, onOpen, onOpenMenu, onDelete, renderBotItem, groupByRepo } = props
  const { toggle: toggleLineage } = lineage
  const rowPhaseOf = useCombinedFoldPhase(lineage.phaseOf, inactive.phaseOf)
  const phaseFor = useCombinedFoldPhase(sectionPhaseOf, rowPhaseOf)
  const renderItem = useCallback(
    (info: { item: WorkspaceListItem; index: number; section: Section }) => {
      const { row, view } = info.item
      if (view.botFacts || view.botChatLine || view.botWorkspace) {
        return (
          <FoldRow phase={sectionPhaseOf(info.section, info.index)} reduced={reduced}>
            <RowBoundary of={[info.item]}>{renderBotItem(info)}</RowBoundary>
          </FoldRow>
        )
      }
      const away = isAway(row)
      return (
        <FoldRow phase={phaseFor(info.section, info.index)} reduced={reduced}>
          <RowBoundary of={[info.item]}>
            {indentProjectContent(
              info.section,
              <SimpleWorkspaceRow
                item={row}
                view={away ? { ...view, dimmed: true } : view}
                status={!away && hasWorktreeAgentState(row) ? getWorktreeDotStatus(row) : null}
                computer={computerTitle(row)}
                hideProject={groupByRepo && !view.showProjectName}
                childrenNeedingYou={away ? 0 : (childrenNeedingYou.get(attentionKeyOf(row)) ?? 0)}
                lastChild={isLastLineageChild(info.section.data, info.index)}
                computerId={computerOf(row)}
                onPress={onOpen}
                onLongPress={away ? undefined : onOpenMenu}
                onDelete={away ? undefined : onDelete}
                onToggleLineage={searching ? undefined : toggleLineage}
              />
            )}
          </RowBoundary>
        </FoldRow>
      )
    },
    [
      renderBotItem,
      computerTitle,
      isAway,
      groupByRepo,
      childrenNeedingYou,
      attentionKeyOf,
      computerOf,
      onOpen,
      onOpenMenu,
      onDelete,
      searching,
      toggleLineage,
      phaseFor,
      sectionPhaseOf,
      reduced
    ]
  )

  return { sections: lineage.sections, renderItem, renderSectionHeader, renderSectionFooter }
}
