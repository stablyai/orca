import { useCallback, useMemo, useState, type ReactElement } from 'react'
import { useSharedNow } from '../../hooks/use-now'
import { HostPendingCreationRow } from '../../host-screen/workspace-list/host-pending-creation-row'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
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
import { SimpleMoreLine, SimpleSectionHeading } from './SimpleSectionHeading'
import { SimpleWorkspaceRow } from './SimpleWorkspaceRow'
import { splitInactiveWorkspaces } from './simple-workspace-fold'

const childKey = (computer: string | undefined, worktreeId: string) =>
  `${computer ?? ''}\u0000${worktreeId}`

// Home scopes listed rows' ids with their computer ("id\0host"); the rows it draws carry the wire id.
function unscoped(id: string, computer: string | undefined): string {
  const suffix = `\u0000${computer ?? ''}`
  return computer && id.endsWith(suffix) ? id.slice(0, -suffix.length) : id
}

/** Home's Workspaces in Simple rows: quiet headings, one-line rows, and older rows folded per project. */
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
  const t = useMobileTranslation()
  const { searching, collapsedGroups, onToggleCollapsed, computerOf } = props
  // Folding only needs the minute; each row ticks its own age.
  const now = useSharedNow(60_000)
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(() => new Set())
  const toggleFold = useCallback((key: string) => {
    setUnfolded((previous) => {
      const next = new Set(previous)
      if (!next.delete(key)) {
        next.add(key)
      }
      return next
    })
  }, [])

  const { sections, foldedCounts } = useMemo(() => {
    const counts = new Map<string, number>()
    if (searching) {
      return { sections: props.sections, foldedCounts: counts }
    }
    const next = props.sections.map((section) => {
      const { shown, folded } = splitInactiveWorkspaces(section.data, now)
      if (folded.length === 0) {
        return section
      }
      counts.set(section.key, folded.length)
      return unfolded.has(section.key) ? section : { ...section, data: shown }
    })
    return { sections: next, foldedCounts: counts }
  }, [searching, props.sections, now, unfolded])

  const childrenNeedingYou = useMemo(() => {
    const counts = new Map<string, number>()
    for (const row of props.allRows) {
      if (
        row.parentWorktreeId &&
        hasWorktreeAgentState(row) &&
        getWorktreeDotStatus(row) === 'permission'
      ) {
        const computer = computerOf(row)
        const key = childKey(computer, unscoped(row.parentWorktreeId, computer))
        counts.set(key, (counts.get(key) ?? 0) + 1)
      }
    }
    return counts
  }, [props.allRows, computerOf])

  const renderSectionHeader = useCallback(
    ({ section }: { section: Section }) => {
      const collapseKey = section.collapseKey ?? section.key
      return (
        <>
          {section.title ? (
            <SimpleSectionHeading
              title={section.title}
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
    [collapsedGroups, searching, onToggleCollapsed]
  )

  const renderSectionFooter = useCallback(
    ({ section }: { section: Section }) => {
      const folded = foldedCounts.get(section.key)
      if (!folded) {
        return null
      }
      const label = unfolded.has(section.key)
        ? t('homeWorkspaces.simple.showFewer', 'Show fewer')
        : t('homeWorkspaces.simple.more', '{{count}} more', { count: folded })
      return <SimpleMoreLine label={label} onPress={() => toggleFold(section.key)} />
    },
    [foldedCounts, unfolded, t, toggleFold]
  )

  const { computerTitle, onOpen, onToggleLineage, renderBotItem } = props
  const renderItem = useCallback(
    (info: { item: WorkspaceListItem }) => {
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

  return { sections, renderItem, renderSectionHeader, renderSectionFooter }
}
