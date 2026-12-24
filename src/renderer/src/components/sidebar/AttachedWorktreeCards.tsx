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
import { useAppStoreKey, useAppStoreKeyWhen } from '@/store/use-app-store-keys'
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
import type { BotWorkerTaskOf } from '../../../../shared/bots/bot-worker-title'
import type { WorktreeRow } from '../../../../shared/sidebar-list/row-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import { isActiveSidebarWorkspace } from '../../../../shared/sidebar-list/selection/active-workspace'
import { getWorktreeLineageGroupKey } from '../../../../shared/sidebar-list/sections/group-keys'
import {
  selectSidebarCycleOrigin,
  useRowKeyboardPreview
} from '@/components/sidebar/worktree-list/navigation/sidebar-keyboard-cycle-state'
import { getWorktreeHostIdentity } from '../../../../shared/worktree/host-qualified-identity'
import { botWorkerLineRowKey } from '../../../../shared/sidebar-list/sidebar-reveal-target'
import { botLineLanes, walkVisibleBotLines } from '../../../../shared/bots/bot-line-lanes'
import { hasLineLogo } from './workspace-card/surface/WorktreeCardLineAgent'
import { useWorktreeActivityStatuses } from './workspace-card/activity/use-worktree-activity-statuses'
import { lineageChildRef } from '../../../../shared/sidebar-list/sections/row-builders'
import { createHostScopedRepoOf } from '../../../../shared/sidebar-list/feed/sidebar-feed-index'
import { getIndexedRepoMap } from '@/store/repos/repository-catalog-index'
import { appStoreActions } from '@/store/actions'

const COMPACT_LINES = { compactLine: true, v2: true }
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
  lineTaskOf,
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
  /** What a line's worker was asked to do, which names the line. */
  lineTaskOf?: BotWorkerTaskOf
  /** Runs when a card is opened, as a sidebar card closes the workspace board. */
  onOpen?: () => void
}): React.JSX.Element {
  // Full-page Tasks/Activity views have no selected workspace card, as in the workspace list.
  const openWorktreeId = useAppStore(selectSidebarCycleOrigin)
  const openHostId = useAppStoreKey(
    'activeWorkspaceExecutionHostId',
    (activeWorkspaceExecutionHostId) => activeWorkspaceExecutionHostId ?? null
  )
  const repos = useAppStoreKey('repos')
  const ownershipIndex = useWindowOwnershipIndex()
  const collapsedGroups = useAppStoreKey('collapsedGroups')
  const toggleCollapsedGroup = appStoreActions.toggleCollapsedGroup
  const stableRoots = useSameItems(roots)
  const { lanes, childLaneIds, byId, agentlessGroups } = useMemo(() => {
    const found: Worktree[] = []
    const byId = new Map<string, Worktree[]>()
    // Lines listed as some line's child: only their waiting state reorders siblings.
    const childIds: string[] = []
    // Siblings none of which was created with an agent, by parent: only these wait for one to show up.
    const agentlessGroups = new Map<string, readonly Worktree[]>()
    if (!compactLine) {
      return { lanes: found, childLaneIds: childIds, byId, agentlessGroups }
    }
    const seen = new Set<string>()
    const visit = (line: Worktree) => {
      const identity = getWorktreeHostIdentity(line)
      if (seen.has(identity)) {
        return
      }
      seen.add(identity)
      found.push(line)
      const copies = byId.get(line.id) ?? []
      copies.push(line)
      byId.set(line.id, copies)
      const children = lineageChildrenByParentIdentity.get(identity) ?? []
      if (children.length > 0 && !children.some((child) => child.createdWithAgent)) {
        agentlessGroups.set(identity, children)
      }
      for (const child of children) {
        childIds.push(child.id)
        visit(child)
      }
    }
    for (const root of stableRoots) {
      visit(root)
    }
    return { lanes: found, childLaneIds: childIds, byId, agentlessGroups }
  }, [compactLine, stableRoots, lineageChildrenByParentIdentity])
  const preview = useRowKeyboardPreview(
    compactLine
      ? (current) =>
          byId.get(current.worktreeId)?.some((line) =>
            isActiveSidebarWorkspace(line, {
              worktreeId: current.worktreeId,
              hostId: current.executionHostId
            })
          ) ?? false
      : null
  )
  const activeWorktreeId = preview ? preview.worktreeId : openWorktreeId
  const activeHostId = preview ? preview.executionHostId : openHostId
  // Filesystem paths can include newlines, but no workspace path can contain NUL.
  const laneIdsKey = useMemo(() => lanes.map((line) => line.id).join('\0'), [lanes])
  const laneIds = useMemo(() => (laneIdsKey ? laneIdsKey.split('\0') : []), [laneIdsKey])
  const laneStatuses = useWorktreeActivityStatuses(laneIds)
  // Only these lines' own collapsed and waiting states reshape their layout.
  const collapsedKey = useMemo(
    () =>
      lanes
        .map(getWorktreeLineageGroupKey)
        .filter((key) => collapsedGroups.has(key))
        .join('\0'),
    [lanes, collapsedGroups]
  )
  const waitingKey = useMemo(
    () => childLaneIds.filter((id) => laneStatuses.get(id) === 'permission').join('\0'),
    [childLaneIds, laneStatuses]
  )
  const agentlessKey = useAppStoreKeyWhen(
    agentlessGroups.size > 0,
    'agentStatusByPaneKey',
    ({ projection }) =>
      [...agentlessGroups.keys()]
        .filter((parent) =>
          agentlessGroups.get(parent)!.every(({ id }) => !projection.list(id).some(hasLineLogo))
        )
        .join('\0'),
    ''
  )
  const agentlessParents = useMemo(() => new Set(agentlessKey.split('\0')), [agentlessKey])
  const repoOf = useMemo(() => createHostScopedRepoOf(repos, getIndexedRepoMap(repos)), [repos])
  const families = useMemo(() => {
    if (!compactLine) {
      return []
    }
    return buildBotLineFamilies(stableRoots, lineageChildrenByParentIdentity, {
      collapsedGroups: new Set(collapsedKey ? collapsedKey.split('\0') : []),
      waitingIds: new Set(waitingKey ? waitingKey.split('\0') : []),
      repoOf
    })
  }, [compactLine, stableRoots, lineageChildrenByParentIdentity, collapsedKey, waitingKey, repoOf])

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
                  data-line-group-agentless={
                    frame.parent !== null && agentlessParents.has(rows[frame.parent].rowKey)
                      ? ''
                      : undefined
                  }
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
                    lineTask={lineTaskOf?.(row.worktree)}
                    nativeDragEnabled={false}
                    flushSurface
                    contentIndent={frame.contentIndent}
                    lineageChildCount={row.lineageChildCount}
                    lineageChildRefs={row.lineageChildRefs}
                    lineageCollapsed={row.lineageCollapsed}
                    lineageDescendantIdentities={row.lineageDescendantIdentities}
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
    const repo = repoOf(worktree)
    const { windowMarkerOwnerKey, windowMarkerLabel } = markerOf(worktree, repo)
    const isWindowMarker = windowMarkerOwnerKey !== null
    const rowActive = !isWindowMarker && isActive(worktree)
    const card = (
      <WorktreeCard
        key={identity}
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
                  key={getWorktreeHostIdentity(child)}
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
    repoOf
  }: {
    collapsedGroups: ReadonlySet<string>
    waitingIds: ReadonlySet<string>
    repoOf: (worktree: Worktree) => Repo | undefined
  }
) {
  return roots.map((root) => {
    const rows: WorktreeRow[] = []
    walkVisibleBotLines(
      [root],
      (line) => childrenByParentIdentity.get(getWorktreeHostIdentity(line)) ?? [],
      getWorktreeHostIdentity,
      {
        isCollapsed: (line) => collapsedGroups.has(getWorktreeLineageGroupKey(line)),
        needsYou: (child) => waitingIds.has(child.id),
        onVisit: (line, depth, children, lineageCollapsed) => {
          const identity = getWorktreeHostIdentity(line)
          const lineageGroupKey = getWorktreeLineageGroupKey(line)
          const summaryChildren =
            lineageCollapsed && children.length > 0
              ? botLineLanes(
                  line,
                  (parent) => childrenByParentIdentity.get(getWorktreeHostIdentity(parent)) ?? [],
                  getWorktreeHostIdentity
                )
              : children
          rows.push({
            type: 'item',
            rowKey: identity,
            sectionKey: '',
            worktree: line,
            repo: repoOf(line),
            depth,
            groupDepth: 0,
            isLastLineageChild: false,
            lineageChildCount: children.length,
            lineageChildRefs: summaryChildren.map((child) => lineageChildRef(child, repoOf(child))),
            lineageGroupKey,
            lineageCollapsed,
            lineageDescendantIdentities: summaryChildren.map(getWorktreeHostIdentity)
          })
        }
      }
    )
    return {
      rows,
      projection: buildLineageRowProjection(rows, 'none', true, false, COMPACT_LINES)
    }
  })
}
