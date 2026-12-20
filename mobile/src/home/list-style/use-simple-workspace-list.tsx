import { useCallback, type ReactElement } from 'react'
import { HostPendingCreationRow } from '../../host-screen/workspace-list/host-pending-creation-row'
import { projectGroupHeaderIndent } from '../../worktree/project-sections/project-group-indent'
import {
  getWorktreeDotStatus,
  hasWorktreeAgentState
} from '../../worktree/workspace-list/workspace-list-ordering'
import type {
  Section,
  WorkspaceListItem,
  Worktree
} from '../../worktree/workspace-list/workspace-list-types'
import { SimpleSectionHeading } from './SimpleSectionHeading'
import { SimpleWorkspaceRow } from './SimpleWorkspaceRow'
import { isLastLineageChild } from './simple-workspace-fold'
import { useChildrenNeedingYou, useInactiveFolds } from './use-simple-workspace-parts'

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
  computerTitle: (row: Worktree) => string | null
  onOpen: (row: Worktree) => void
  onToggleCollapsed: (key: string) => void
  onToggleLineage: (item: WorkspaceListItem) => void
  /** Bot rows keep their own drawing. */
  renderBotItem: (info: { item: WorkspaceListItem }) => ReactElement
}) {
  const { searching, collapsedGroups, onToggleCollapsed, computerOf } = props
  const folds = useInactiveFolds(props.sections, !searching)
  const parentKeyOf = useCallback(
    (child: Worktree) => {
      const computer = computerOf(child)
      return child.parentWorktreeId
        ? childKey(computer, unscoped(child.parentWorktreeId, computer))
        : null
    },
    [computerOf]
  )
  const childrenNeedingYou = useChildrenNeedingYou(props.allRows, parentKeyOf)
  const firstKey = folds.sections[0]?.key

  const renderSectionHeader = useCallback(
    ({ section }: { section: Section }) => {
      const collapseKey = section.collapseKey ?? section.key
      return (
        <>
          {section.title ? (
            <SimpleSectionHeading
              title={section.title}
              first={section.key === firstKey}
              collapsed={searching ? false : collapsedGroups.has(collapseKey)}
              indent={projectGroupHeaderIndent(section.projectGroupDepth)}
              onToggle={searching ? undefined : () => onToggleCollapsed(collapseKey)}
            />
          ) : null}
          {section.pendingCreations?.map((creation) => (
            <HostPendingCreationRow key={creation.key} creation={creation} />
          ))}
        </>
      )
    },
    [collapsedGroups, searching, onToggleCollapsed, firstKey]
  )

  const { renderFooter } = folds
  const renderSectionFooter = useCallback(
    ({ section }: { section: Section }) => renderFooter(section),
    [renderFooter]
  )

  const { computerTitle, onOpen, onToggleLineage, renderBotItem } = props
  const renderItem = useCallback(
    (info: { item: WorkspaceListItem; index: number; section: Section }) => {
      const { row, view } = info.item
      if (view.botFacts || view.botChatLine || view.botWorkspace) {
        return renderBotItem(info)
      }
      return (
        <SimpleWorkspaceRow
          item={row}
          view={view}
          status={hasWorktreeAgentState(row) ? getWorktreeDotStatus(row) : null}
          computer={computerTitle(row)}
          childrenNeedingYou={
            childrenNeedingYou.get(childKey(computerOf(row), row.worktreeId)) ?? 0
          }
          lastChild={isLastLineageChild(info.section.data, info.index)}
          onPress={onOpen}
          onToggleLineage={searching ? undefined : onToggleLineage}
        />
      )
    },
    [
      renderBotItem,
      computerTitle,
      childrenNeedingYou,
      computerOf,
      onOpen,
      searching,
      onToggleLineage
    ]
  )

  return { sections: folds.sections, renderItem, renderSectionHeader, renderSectionFooter }
}
