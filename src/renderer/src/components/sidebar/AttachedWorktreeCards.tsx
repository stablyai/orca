import React, { useMemo } from 'react'
import WorktreeCard from '@/components/sidebar/workspace-card/surface/WorktreeCard'
import { stopNestedWorktreeCardBubble } from '@/components/sidebar/worktree-list/rows/header-event-guards'
import {
  FLUSH_CARD_MIN_CONTENT_INSET,
  getLineageChildrenInlineStyle,
  LEGACY_STATUS_LANE_CENTER,
  LINEAGE_CHILDREN_INLINE_OFFSET,
  WORKTREE_CARD_SURFACE_LEFT_INSET
} from '@/components/sidebar/worktree-list/rows/indentation'
import { LineageGuides } from '@/components/sidebar/worktree-list/rows/lineage-guides'
import type { LineageRail } from '@/components/sidebar/worktree-list/listing/lineage-row-projection'
import { useAppStore } from '@/store'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { Worktree } from '../../../../shared/worktree/types'
import { isActiveSidebarWorkspace } from '../../../../shared/sidebar-list/selection/active-workspace'
import { getWorktreeLineageGroupKey } from '../../../../shared/sidebar-list/sections/group-keys'
import { getActiveSidebarWorkspaceId } from '../../../../shared/workspace/identity/workspace-scope'
import { getWorktreeHostIdentity } from '../../../../shared/worktree/host-qualified-identity'
import { botWorkerLineRowKey } from '../../../../shared/sidebar-list/sidebar-reveal-target'
import { botLineLanes, lanesNeedingYouFirst } from '../../../../shared/bots/bot-line-lanes'
import { useWorktreeActivityStatuses } from './workspace-card/activity/use-worktree-activity-statuses'

const COMPACT_CARD_CONTENT_LEFT = WORKTREE_CARD_SURFACE_LEFT_INSET + FLUSH_CARD_MIN_CONTENT_INSET
const COMPACT_CHILD_ROW_OFFSET = COMPACT_CARD_CONTENT_LEFT + LINEAGE_CHILDREN_INLINE_OFFSET
const CHILDREN_INLINE_STYLE = getLineageChildrenInlineStyle(LINEAGE_CHILDREN_INLINE_OFFSET)

/** Worktree cards attached to a folder workspace, each with its own child worktrees folded beneath it. */
export function AttachedWorktreeCards({
  roots,
  lineageChildrenByParentIdentity,
  showProjectName = false,
  compactLine = false,
  lineOwnerHostId,
  affiliateListMode = false,
  lineNotes,
  onOpen
}: {
  roots: readonly Worktree[]
  lineageChildrenByParentIdentity: ReadonlyMap<string, Worktree[]>
  /** Names the card's project, for a list that mixes projects. */
  showProjectName?: boolean
  /** One Compact line per card, as under a bot. */
  compactLine?: boolean
  /** The bot's computer, for lines under a bot: a line on another paired server names it. */
  lineOwnerHostId?: ExecutionHostId
  /** The flat card style of a panel, not the sidebar's. */
  affiliateListMode?: boolean
  /** A muted note after a line's name, by worktree id, as under a bot's chat. */
  lineNotes?: ReadonlyMap<string, string>
  /** Runs when a card is opened, as a sidebar card closes the workspace board. */
  onOpen?: () => void
}): React.JSX.Element {
  // Full-page Tasks/Activity views have no selected workspace card, as in the workspace list.
  const activeWorktreeId = useAppStore((s) =>
    s.activeView === 'tasks' || s.activeView === 'activity'
      ? null
      : getActiveSidebarWorkspaceId(s.activeWorkspaceKey, s.activeWorktreeId)
  )
  const activeHostId = useAppStore((s) => s.activeWorkspaceExecutionHostId ?? null)
  const repos = useAppStore((s) => s.repos)
  const collapsedGroups = useAppStore((s) => s.collapsedGroups)
  const toggleCollapsedGroup = useAppStore((s) => s.toggleCollapsedGroup)
  const repoById = new Map(repos.map((repo) => [repo.id, repo]))
  const laneIdsKey = useMemo(() => {
    if (!compactLine) {
      return ''
    }
    const ids: string[] = []
    const seen = new Set<string>()
    const visit = (line: Worktree) => {
      const identity = getWorktreeHostIdentity(line)
      if (seen.has(identity)) {
        return
      }
      seen.add(identity)
      ids.push(line.id)
      for (const child of lineageChildrenByParentIdentity.get(identity) ?? []) {
        visit(child)
      }
    }
    for (const root of roots) {
      visit(root)
    }
    return ids.join('\n')
  }, [compactLine, roots, lineageChildrenByParentIdentity])
  const laneIds = useMemo(() => (laneIdsKey ? laneIdsKey.split('\n') : []), [laneIdsKey])
  const laneStatuses = useWorktreeActivityStatuses(laneIds)

  const ancestors = new Set<string>()
  const childrenOf = (line: Worktree) =>
    (lineageChildrenByParentIdentity.get(getWorktreeHostIdentity(line)) ?? []).filter(
      (child) => !ancestors.has(getWorktreeHostIdentity(child))
    )
  // An affiliate list uses a 12px glyph slot with 4px side padding.
  const laneCenter =
    COMPACT_CARD_CONTENT_LEFT + (affiliateListMode ? 10 : LEGACY_STATUS_LANE_CENTER)
  // A tick stops 8px short of the glyph (8px dot, 12px affiliate glyph), as the workspace list's does.
  const tickEndBeforeLaneCenter = (affiliateListMode ? 6 : 4) + 8

  const renderCard = (
    worktree: Worktree,
    rowLeft = 0,
    parentRail: number | null = null,
    last = true,
    rails: LineageRail | null = null
  ): React.JSX.Element => {
    const identity = getWorktreeHostIdentity(worktree)
    ancestors.add(identity)
    const directChildren = childrenOf(worktree)
    const children = compactLine
      ? lanesNeedingYouFirst(directChildren, (line) => laneStatuses.get(line.id) === 'permission')
      : directChildren
    const groupKey = getWorktreeLineageGroupKey(worktree)
    const collapsed = collapsedGroups.has(groupKey)
    const hasChildren = children.length > 0
    const showChildren = hasChildren && !collapsed
    const summaryChildren =
      compactLine && collapsed && hasChildren
        ? botLineLanes(worktree, childrenOf, getWorktreeHostIdentity)
        : children
    const childRail = rowLeft + laneCenter
    const childRails = parentRail !== null && !last ? { x: parentRail, next: rails } : rails
    const isActive = isActiveSidebarWorkspace(worktree, {
      worktreeId: activeWorktreeId,
      hostId: activeHostId
    })
    const card = (
      <WorktreeCard
        key={worktree.id}
        worktree={worktree}
        repo={repoById.get(worktree.repoId)}
        isActive={isActive}
        isActiveSurface={!affiliateListMode && isActive}
        onWorktreeCardClick={onOpen}
        hideRepoBadge={false}
        showProjectName={showProjectName}
        compactLine={compactLine}
        // A bot's line is its own rename target, apart from the same worktree's card elsewhere.
        renameRowKey={compactLine ? botWorkerLineRowKey(identity) : undefined}
        lineOwnerHostId={lineOwnerHostId}
        lineNote={lineNotes?.get(worktree.id)}
        nativeDragEnabled={false}
        // A regular nested child row's geometry, so a selected row's glyph clears its border.
        flushSurface
        contentIndent={0}
        affiliateListMode={affiliateListMode}
        lineageChildCount={children.length}
        lineageChildWorktreeIds={compactLine ? summaryChildren.map((line) => line.id) : undefined}
        lineageCollapsed={collapsed}
        lineageChildren={
          showChildren
            ? children.map((child, index) => (
                <div
                  key={child.id}
                  onClick={stopNestedWorktreeCardBubble}
                  onDoubleClick={stopNestedWorktreeCardBubble}
                  onDragStart={stopNestedWorktreeCardBubble}
                >
                  {renderCard(
                    child,
                    rowLeft + COMPACT_CHILD_ROW_OFFSET,
                    childRail,
                    index === children.length - 1,
                    childRails
                  )}
                </div>
              ))
            : undefined
        }
        lineageChildrenStyle={hasChildren ? CHILDREN_INLINE_STYLE : undefined}
        lineageGuide={
          compactLine && (parentRail !== null || showChildren) ? (
            <LineageGuides
              guides={{
                rails,
                branch:
                  parentRail === null
                    ? null
                    : { x: parentRail, to: childRail - tickEndBeforeLaneCenter, last },
                stem: showChildren ? childRail : null
              }}
              rowLeft={rowLeft}
              before={0}
              hidden={false}
            />
          ) : undefined
        }
        onLineageToggle={
          hasChildren
            ? (event) => {
                event.preventDefault()
                event.stopPropagation()
                toggleCollapsedGroup(groupKey)
              }
            : undefined
        }
      />
    )
    ancestors.delete(identity)
    // A bot's lines carry their identity, so "Reveal current" can find the open one; one block keeps
    // a flex list's gap from opening between a line's stem and its children.
    return compactLine ? (
      <div key={worktree.id} data-bot-sidebar-line={identity}>
        {card}
      </div>
    ) : (
      card
    )
  }

  return <>{roots.map((worktree) => renderCard(worktree))}</>
}
