import React, { useMemo } from 'react'
import WorktreeCard from '@/components/sidebar/workspace-card/surface/WorktreeCard'
import { stopNestedWorktreeCardBubble } from '@/components/sidebar/worktree-list/rows/header-event-guards'
import {
  getLineageChildrenInlineStyle,
  LINEAGE_CHILDREN_INLINE_OFFSET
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
import { lanesNeedingYouFirst } from '../../../../shared/bots/bot-line-lanes'
import { useWorktreeActivityStatuses } from './workspace-card/activity/use-worktree-activity-statuses'

function lineageRails(xs: readonly number[]): LineageRail | null {
  return xs.reduceRight<LineageRail | null>((next, x) => ({ x, next }), null)
}

const COMPACT_LINEAGE_GUIDE_STYLE: React.CSSProperties &
  Record<'--worktree-lineage-title-center', string> = {
  '--worktree-lineage-title-center': '12px'
}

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

  const renderCard = (
    worktree: Worktree,
    ancestorIdentities: ReadonlySet<string> = new Set(),
    railXs: readonly number[] = []
  ): React.JSX.Element => {
    const identity = getWorktreeHostIdentity(worktree)
    const nextAncestorIdentities = new Set([...ancestorIdentities, identity])
    const directChildren = (lineageChildrenByParentIdentity.get(identity) ?? []).filter(
      (child) => !nextAncestorIdentities.has(getWorktreeHostIdentity(child))
    )
    const children = compactLine
      ? lanesNeedingYouFirst(directChildren, (line) => laneStatuses.get(line.id) === 'permission')
      : directChildren
    const groupKey = getWorktreeLineageGroupKey(worktree)
    const collapsed = collapsedGroups.has(groupKey)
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
        lineageChildWorktreeIds={compactLine ? children.map((line) => line.id) : undefined}
        lineageCollapsed={collapsed}
        lineageChildren={
          !collapsed && children.length > 0
            ? children.map((child, index) => (
                <div
                  key={child.id}
                  className={compactLine ? 'relative' : undefined}
                  data-bot-lineage-line={compactLine || undefined}
                  onClick={stopNestedWorktreeCardBubble}
                  onDoubleClick={stopNestedWorktreeCardBubble}
                  onDragStart={stopNestedWorktreeCardBubble}
                >
                  {compactLine ? (
                    <LineageGuides
                      guides={{
                        rails: lineageRails(railXs),
                        branch: { x: -8, to: 5, last: index === children.length - 1 },
                        stem: null
                      }}
                      before={0}
                      hidden={false}
                    />
                  ) : null}
                  {renderCard(
                    child,
                    nextAncestorIdentities,
                    compactLine && index < children.length - 1 ? [...railXs, -8] : railXs
                  )}
                </div>
              ))
            : undefined
        }
        lineageChildrenStyle={
          children.length > 0
            ? getLineageChildrenInlineStyle(LINEAGE_CHILDREN_INLINE_OFFSET)
            : undefined
        }
        lineageGuide={
          compactLine && children.length > 0 ? (
            <span style={COMPACT_LINEAGE_GUIDE_STYLE}>
              <LineageGuides
                guides={{ rails: null, branch: null, stem: LINEAGE_CHILDREN_INLINE_OFFSET - 8 }}
                before={0}
                hidden={false}
              />
            </span>
          ) : undefined
        }
        onLineageToggle={
          children.length > 0
            ? (event) => {
                event.preventDefault()
                event.stopPropagation()
                toggleCollapsedGroup(groupKey)
              }
            : undefined
        }
      />
    )
    // A bot's lines carry their identity, so "Reveal current" can find the open one; `contents`
    // leaves the list's layout as it was.
    return compactLine ? (
      <div key={worktree.id} className="contents" data-bot-sidebar-line={identity}>
        {card}
      </div>
    ) : (
      card
    )
  }

  return <>{roots.map((worktree) => renderCard(worktree))}</>
}
