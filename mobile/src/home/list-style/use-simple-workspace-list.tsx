import { useCallback, type ReactElement } from 'react'
import { FoldFooter, FoldRow } from '../../components/list/section-fold'
import { useHostListFolds } from '../../host-screen/workspace-list/host-list-fold'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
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
import { useWorkspaceAgentLayout } from './workspace-agent-layout'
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

/** Home's Workspaces in Simple rows: project headings, one-line rows, and older rows folded. */
export function useSimpleWorkspaceList(props: {
  sections: readonly Section[]
  allRows: readonly Worktree[]
  collapsedGroups: ReadonlySet<string>
  searching: boolean
  computerOf: (row: Worktree) => string | undefined
  agentStatusLive: (row: Worktree) => boolean
  computerTitle: (row: Worktree) => string | null
  /** Project headings already name each row's project, except a child from another one. */
  groupByRepo: boolean
  onOpen: (row: Worktree) => void
  onToggleCollapsed: (key: string) => void
  onToggleLineage: (item: WorkspaceListItem) => void
  /** Bot rows keep their own drawing. */
  renderBotItem: (info: { item: WorkspaceListItem }) => ReactElement
}) {
  const { searching, collapsedGroups, computerOf } = props
  const showAgentRows = useWorkspaceAgentLayout() === 'full'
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
  const childrenNeedingYou = useChildrenNeedingYou(props.allRows, attentionKeyOf)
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
        {renderFooter(section)}
      </FoldFooter>
    ),
    [renderFooter, sectionPhaseOf, reduced]
  )

  const { computerTitle, agentStatusLive, onOpen, renderBotItem, groupByRepo } = props
  const { toggle: toggleLineage } = lineage
  const rowPhaseOf = useCombinedFoldPhase(lineage.phaseOf, inactive.phaseOf)
  const phaseFor = useCombinedFoldPhase(sectionPhaseOf, rowPhaseOf)
  const renderItem = useCallback(
    (info: { item: WorkspaceListItem; index: number; section: Section }) => {
      const { row, view } = info.item
      if (view.botFacts || view.botChatLine || view.botWorkspace) {
        return (
          <FoldRow phase={sectionPhaseOf(info.section, info.index)} reduced={reduced}>
            {renderBotItem(info)}
          </FoldRow>
        )
      }
      return (
        <FoldRow phase={phaseFor(info.section, info.index)} reduced={reduced}>
          <SimpleWorkspaceRow
            item={row}
            view={view}
            status={hasWorktreeAgentState(row) ? getWorktreeDotStatus(row) : null}
            computer={computerTitle(row)}
            showAgentRows={showAgentRows}
            statusLive={agentStatusLive(row) && !view.hostContextHealthLabel}
            hideProject={groupByRepo && !view.showProjectName}
            childrenNeedingYou={childrenNeedingYou.get(attentionKeyOf(row)) ?? 0}
            lastChild={isLastLineageChild(info.section.data, info.index)}
            onPress={onOpen}
            onToggleLineage={searching ? undefined : toggleLineage}
          />
        </FoldRow>
      )
    },
    [
      renderBotItem,
      computerTitle,
      showAgentRows,
      agentStatusLive,
      groupByRepo,
      childrenNeedingYou,
      attentionKeyOf,
      onOpen,
      searching,
      toggleLineage,
      phaseFor,
      sectionPhaseOf,
      reduced
    ]
  )

  return { sections: lineage.sections, renderItem, renderSectionHeader, renderSectionFooter }
}
