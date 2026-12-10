import React, { useMemo, useState } from 'react'
import WorktreeCard from '@/components/sidebar/workspace-card/surface/WorktreeCard'
import { stopNestedWorktreeCardBubble } from '@/components/sidebar/worktree-list/rows/header-event-guards'
import {
  getLineageChildrenInlineStyle,
  LINEAGE_CHILDREN_INLINE_OFFSET
} from '@/components/sidebar/worktree-list/rows/indentation'
import { LineageGuides } from '@/components/sidebar/worktree-list/rows/lineage-guides'
import { buildLineageRowProjection } from '@/components/sidebar/worktree-list/listing/lineage-row-projection'
import { useAppStore } from '@/store'
import { formatWindowLabel } from '@/lib/workspace/ownership/window-label'
import {
  getSidebarWorkspaceMarkerWindowKey,
  useWindowOwnershipIndex
} from '@/lib/workspace/ownership/window-ownership-index'
import {
  getWorktreeExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { Worktree } from '../../../../shared/worktree/types'
import type { WorktreeRow } from '../../../../shared/sidebar-list/row-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import { isActiveSidebarWorkspace } from '../../../../shared/sidebar-list/selection/active-workspace'
import { getWorktreeLineageGroupKey } from '../../../../shared/sidebar-list/sections/group-keys'
import { getActiveSidebarWorkspaceId } from '../../../../shared/workspace/identity/workspace-scope'
import { getWorktreeHostIdentity } from '../../../../shared/worktree/host-qualified-identity'
import { botWorkerLineRowKey } from '../../../../shared/sidebar-list/sidebar-reveal-target'
import { botLineLanes, lanesNeedingYouFirst } from '../../../../shared/bots/bot-line-lanes'
import { useWorktreeActivityStatuses } from './workspace-card/activity/use-worktree-activity-statuses'
import { lineageChildRef } from '../../../../shared/sidebar-list/sections/row-builders'

const COMPACT_LINES = { compactLine: true }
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
  const ownershipIndex = useWindowOwnershipIndex()
  const collapsedGroups = useAppStore((s) => s.collapsedGroups)
  const toggleCollapsedGroup = useAppStore((s) => s.toggleCollapsedGroup)
  const stableRoots = useSameItems(roots)
  const { lanes, childLaneIds } = useMemo(() => {
    const found: Worktree[] = []
    // Lines listed as some line's child: only their waiting state reorders siblings.
    const childIds: string[] = []
    if (!compactLine) {
      return { lanes: found, childLaneIds: childIds }
    }
    const seen = new Set<string>()
    const visit = (line: Worktree) => {
      const identity = getWorktreeHostIdentity(line)
      if (seen.has(identity)) {
        return
      }
      seen.add(identity)
      found.push(line)
      for (const child of lineageChildrenByParentIdentity.get(identity) ?? []) {
        childIds.push(child.id)
        visit(child)
      }
    }
    for (const root of stableRoots) {
      visit(root)
    }
    return { lanes: found, childLaneIds: childIds }
  }, [compactLine, stableRoots, lineageChildrenByParentIdentity])
  const laneIdsKey = useMemo(() => lanes.map((line) => line.id).join('\n'), [lanes])
  const laneIds = useMemo(() => (laneIdsKey ? laneIdsKey.split('\n') : []), [laneIdsKey])
  const laneStatuses = useWorktreeActivityStatuses(laneIds)
  // Only these lines' own collapsed and waiting states reshape their layout.
  const layoutStates = useMemo(
    () =>
      JSON.stringify({
        collapsed: lanes.map(getWorktreeLineageGroupKey).filter((key) => collapsedGroups.has(key)),
        waiting: childLaneIds.filter((id) => laneStatuses.get(id) === 'permission')
      }),
    [lanes, childLaneIds, collapsedGroups, laneStatuses]
  )
  const families = useMemo(() => {
    if (!compactLine) {
      return []
    }
    const { collapsed, waiting }: { collapsed: string[]; waiting: string[] } =
      JSON.parse(layoutStates)
    return buildBotLineFamilies(stableRoots, lineageChildrenByParentIdentity, {
      collapsedGroups: new Set(collapsed),
      waitingIds: new Set(waiting),
      repoById: new Map(repos.map((repo) => [repo.id, repo]))
    })
  }, [compactLine, stableRoots, lineageChildrenByParentIdentity, layoutStates, repos])

  const isActive = (worktree: Worktree) =>
    isActiveSidebarWorkspace(worktree, { worktreeId: activeWorktreeId, hostId: activeHostId })
  const markerOf = (worktree: Worktree, repo: Repo | undefined) => {
    const resolvedHostId = getWorktreeExecutionHostId(worktree, repo, lineOwnerHostId)
    const ownerKey = getSidebarWorkspaceMarkerWindowKey(worktree.id, resolvedHostId, ownershipIndex)
    return {
      windowMarkerOwnerKey: ownerKey,
      windowMarkerLabel: ownerKey ? formatWindowLabel(ownerKey, ownershipIndex.snapshot) : null
    }
  }
  const lineageToggle = (groupKey: string) => (event: React.MouseEvent) => {
    event.preventDefault()
    event.stopPropagation()
    toggleCollapsedGroup(groupKey)
  }

  if (compactLine) {
    // One block per root keeps a flex list's gap from opening between a line's stem and its children.
    return (
      <>
        {families.map(({ rows, projection }) => (
          <div key={rows[0].rowKey}>
            {rows.map((row, index) => {
              const frame = projection.frames[index]
              const { windowMarkerOwnerKey, windowMarkerLabel } = markerOf(row.worktree, row.repo)
              const isWindowMarker = windowMarkerOwnerKey !== null
              const rowActive = !isWindowMarker && isActive(row.worktree)
              return (
                <div
                  key={row.rowKey}
                  // A bot's lines carry their identity, so "Reveal current" can find the open one.
                  data-bot-sidebar-line={row.rowKey}
                  data-worktree-window-marker={isWindowMarker ? 'true' : undefined}
                  data-worktree-lineage-row={frame.guides ? '' : undefined}
                  data-worktree-lineage-compact={frame.guides ? '' : undefined}
                  className="relative"
                  style={{
                    paddingLeft: frame.left || undefined,
                    paddingTop: frame.before || undefined,
                    paddingBottom: frame.closing + frame.after || undefined
                  }}
                >
                  <WorktreeCard
                    worktree={row.worktree}
                    repo={row.repo}
                    isActive={rowActive}
                    isActiveSurface={rowActive}
                    windowMarkerLabel={windowMarkerLabel}
                    windowMarkerOwnerKey={windowMarkerOwnerKey}
                    onWorktreeCardClick={onOpen}
                    hideRepoBadge={false}
                    showProjectName={showProjectName}
                    compactLine
                    // A bot's line is its own rename target, apart from the same worktree's card elsewhere.
                    renameRowKey={botWorkerLineRowKey(row.rowKey)}
                    lineOwnerHostId={lineOwnerHostId}
                    lineNote={lineNotes?.get(row.worktree.id)}
                    nativeDragEnabled={false}
                    flushSurface
                    contentIndent={frame.contentIndent}
                    lineageChildCount={row.lineageChildCount}
                    lineageChildRefs={row.lineageChildRefs}
                    lineageCollapsed={row.lineageCollapsed}
                    onLineageToggle={
                      row.lineageChildCount > 0 && row.lineageGroupKey
                        ? lineageToggle(row.lineageGroupKey)
                        : undefined
                    }
                  />
                  {frame.guides && (
                    <LineageGuides guides={frame.guides} before={frame.before} hidden={false} />
                  )}
                </div>
              )
            })}
          </div>
        ))}
      </>
    )
  }

  const repoById = new Map(repos.map((repo) => [repo.id, repo]))
  const ancestors = new Set<string>()
  const childrenOf = (line: Worktree) =>
    (lineageChildrenByParentIdentity.get(getWorktreeHostIdentity(line)) ?? []).filter(
      (child) => !ancestors.has(getWorktreeHostIdentity(child))
    )
  const renderCard = (worktree: Worktree): React.JSX.Element => {
    const identity = getWorktreeHostIdentity(worktree)
    ancestors.add(identity)
    const children = childrenOf(worktree)
    const groupKey = getWorktreeLineageGroupKey(worktree)
    const collapsed = collapsedGroups.has(groupKey)
    const hasChildren = children.length > 0
    const repo = repoById.get(worktree.repoId)
    const { windowMarkerOwnerKey, windowMarkerLabel } = markerOf(worktree, repo)
    const isWindowMarker = windowMarkerOwnerKey !== null
    const rowActive = !isWindowMarker && isActive(worktree)
    const card = (
      <WorktreeCard
        key={worktree.id}
        worktree={worktree}
        repo={repo}
        isActive={rowActive}
        isActiveSurface={!affiliateListMode && rowActive}
        windowMarkerLabel={windowMarkerLabel}
        windowMarkerOwnerKey={windowMarkerOwnerKey}
        onWorktreeCardClick={onOpen}
        hideRepoBadge={false}
        showProjectName={showProjectName}
        nativeDragEnabled={false}
        // A regular nested child row's geometry, so a selected row's glyph clears its border.
        flushSurface
        contentIndent={0}
        affiliateListMode={affiliateListMode}
        lineageChildCount={children.length}
        lineageCollapsed={collapsed}
        lineageChildren={
          hasChildren && !collapsed
            ? children.map((child) => (
                <div
                  key={child.id}
                  onClick={stopNestedWorktreeCardBubble}
                  onDoubleClick={stopNestedWorktreeCardBubble}
                  onDragStart={stopNestedWorktreeCardBubble}
                >
                  {renderCard(child)}
                </div>
              ))
            : undefined
        }
        lineageChildrenStyle={hasChildren ? CHILDREN_INLINE_STYLE : undefined}
        onLineageToggle={hasChildren ? lineageToggle(groupKey) : undefined}
      />
    )
    ancestors.delete(identity)
    return card
  }

  return <>{roots.map((worktree) => renderCard(worktree))}</>
}

/** The same array back while it holds the same items, so a caller's fresh copy keeps the memos above warm. */
function useSameItems<T>(items: readonly T[]): readonly T[] {
  const [held, setHeld] = useState(items)
  const same =
    held === items ||
    (held.length === items.length && held.every((item, index) => item === items[index]))
  if (!same) {
    setHeld(items)
  }
  return same ? held : items
}

/** Each root's lines as flat rows, laid out by the workspace list's own lineage projection. */
function buildBotLineFamilies(
  roots: readonly Worktree[],
  childrenByParentIdentity: ReadonlyMap<string, Worktree[]>,
  {
    collapsedGroups,
    waitingIds,
    repoById
  }: {
    collapsedGroups: ReadonlySet<string>
    waitingIds: ReadonlySet<string>
    repoById: ReadonlyMap<string, Repo>
  }
) {
  const ancestors = new Set<string>()
  const childrenOf = (line: Worktree) =>
    (childrenByParentIdentity.get(getWorktreeHostIdentity(line)) ?? []).filter(
      (child) => !ancestors.has(getWorktreeHostIdentity(child))
    )
  return roots.map((root) => {
    const rows: WorktreeRow[] = []
    const visit = (line: Worktree, depth: number) => {
      const identity = getWorktreeHostIdentity(line)
      ancestors.add(identity)
      const children = lanesNeedingYouFirst(childrenOf(line), (child) => waitingIds.has(child.id))
      const lineageGroupKey = getWorktreeLineageGroupKey(line)
      const lineageCollapsed = collapsedGroups.has(lineageGroupKey)
      const summaryChildren =
        lineageCollapsed && children.length > 0
          ? botLineLanes(line, childrenOf, getWorktreeHostIdentity)
          : children
      rows.push({
        type: 'item',
        rowKey: identity,
        sectionKey: '',
        worktree: line,
        repo: repoById.get(line.repoId),
        depth,
        groupDepth: 0,
        isLastLineageChild: false,
        lineageChildCount: children.length,
        lineageChildRefs: summaryChildren.map((child) =>
          lineageChildRef(child, repoById.get(child.repoId))
        ),
        lineageGroupKey,
        lineageCollapsed
      })
      if (!lineageCollapsed) {
        for (const child of children) {
          visit(child, depth + 1)
        }
      }
      ancestors.delete(identity)
    }
    visit(root, 0)
    return {
      rows,
      projection: buildLineageRowProjection(rows, 'none', false, false, COMPACT_LINES)
    }
  })
}
