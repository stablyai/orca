import { DesktopTreeControls } from './DesktopTreeControls'
import { groupRoots } from './desktop-layout'
import { chatPaneKeySessionId } from '#shared/agent-session/view/chat-pane-address'
import { SessionBranchContext } from '../../workspace-actions/context-menu/agent-row-menu-target'
import { useDesktopTree } from './use-desktop-tree'
import { useDesktopBranchSignal } from './use-desktop-branch-signal'
import type { BranchContext } from './worktree-agent-branch-context'
import React, { useCallback, useLayoutEffect, useMemo, useRef } from 'react'
import { appStoreActions } from '@/store/actions'
import { Collapse } from '@/components/ui/collapse'
import { useAppStoreEntry } from '@/store/use-app-store-keys'
import DashboardAgentRow from '@/components/dashboard/DashboardAgentRow'
import { useNow } from '@/lib/window-activity/use-now'
import { useAgentPresentation, useWorktreeAgentRow } from './useWorktreeAgentRows'
import { useHostRootKeys } from './use-worktree-agent-host-roots'
import { useUnarchivedAgentKeys } from '../../threads/unified/unarchived-agent-rows'
import { dismissAgent, useRowArchive } from '../../threads/unified/use-row-archive'
import { KeyedSummary } from './worktree-card-agent-keyed-summary'
import { isAgentRowUnvisited } from './worktree-card-agent-ack-inputs'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { useWorktreeAgentDisplay } from './use-worktree-agent-display'
import { cn } from '@/lib/class-names'
import { useFocusedAgentPaneKey } from './focused-agent-row-highlight'
import { CompactAgentExpansion } from './worktree-card-compact-agents'
import { CompactAgentRow } from './worktree-card-compact-agent-row'
import { revealCompactAgentCard } from '../../worktree-list/navigation/worktree-sidebar-reveal'
import { useWorktreeAgentExpansionState } from './worktree-card-agents-expansion-state'
import { useTranslate } from '@/i18n/use-translate'
import { useWorktreeAgentActivation } from '@/lib/agent-session/open/use-worktree-agent-activation'
import {
  useIsWorktreePickingSendTarget,
  useWorktreeAgentSendTargets
} from './use-worktree-agent-send-targets'
import { opensClaudeParentConversation } from '@/lib/agent-session/navigation/claude-agent-row-view'
import { IdleChildAgentGroupRow } from './worktree-card-idle-child-agents'
import type { AgentChildren } from '@/store/slices/agent-status/projection/agent-row-display-model'
import type { DashboardAgentRow as AgentRow } from '@/lib/agent-status/presentation/dashboard-agent-row'

const stopBubble = (event: React.SyntheticEvent) => event.stopPropagation()
type Props = {
  worktreeId: string
  /** The card's host; local and remote copies can share a workspace ID, so activation must name it. */
  executionHostId?: ExecutionHostId
  /** Fold compact agents behind the mark stack in the details row. */
  newCardStyle?: boolean
  className?: string
}

export default React.memo(function WorktreeCardAgents({
  worktreeId,
  executionHostId,
  newCardStyle = false,
  className
}: Props) {
  const allRoots = useAgentPresentation(
    `roots\0${worktreeId}`,
    useCallback((p) => p.display.roots(worktreeId), [worktreeId])
  )
  const roots = useUnarchivedAgentKeys(
    worktreeId,
    useHostRootKeys(worktreeId, executionHostId, allRoots)
  )
  return roots.length ? (
    <WorktreeCardAgentsGate
      worktreeId={worktreeId}
      executionHostId={executionHostId}
      newCardStyle={newCardStyle}
      roots={roots}
      hostFiltered={roots !== allRoots}
      className={className}
    />
  ) : null
})

function WorktreeCardAgentsGate({
  worktreeId,
  executionHostId,
  newCardStyle = false,
  roots,
  hostFiltered,
  className
}: Props & { roots: readonly string[]; hostFiltered: boolean }) {
  const display = useWorktreeAgentDisplay()
  const compact = display.agentActivityDisplayMode === 'compact'
  const expansion = useWorktreeAgentExpansionState(worktreeId, executionHostId)
  const pickingSendTarget = useIsWorktreePickingSendTarget(worktreeId, newCardStyle && compact)
  const foldedInNewStyle =
    newCardStyle && compact && !pickingSendTarget && !expansion.compactRootListExpanded
  const rootRef = useRef<HTMLDivElement | null>(null)
  const previousExpanded = useRef(expansion.compactRootListExpanded)
  useLayoutEffect(() => {
    const wasExpanded = previousExpanded.current
    previousExpanded.current = expansion.compactRootListExpanded
    if (!wasExpanded && expansion.compactRootListExpanded && compact) {
      // Defer reveal one frame to avoid synchronous sidebar layout during the opening animation.
      const handle = requestAnimationFrame(() => revealCompactAgentCard(rootRef.current))
      return () => cancelAnimationFrame(handle)
    }
    return undefined
  }, [compact, expansion.compactRootListExpanded])
  if (foldedInNewStyle) {
    return null
  }
  return (
    <WorktreeCardAgentsBody
      key={JSON.stringify([worktreeId, executionHostId])}
      worktreeId={worktreeId}
      executionHostId={executionHostId}
      newCardStyle={newCardStyle}
      display={display}
      expansion={expansion}
      rootRef={rootRef}
      roots={roots}
      hostFiltered={hostFiltered}
      className={className}
    />
  )
}

function WorktreeCardAgentsBody({
  worktreeId,
  executionHostId,
  newCardStyle = false,
  display,
  expansion,
  rootRef,
  roots,
  hostFiltered,
  className
}: Props & {
  display: ReturnType<typeof useWorktreeAgentDisplay>
  expansion: ReturnType<typeof useWorktreeAgentExpansionState>
  rootRef: React.RefObject<HTMLDivElement | null>
  roots: readonly string[]
  hostFiltered: boolean
}) {
  const t = useTranslate()
  const focusedPaneKey = useFocusedAgentPaneKey(worktreeId)
  const onActivate = useWorktreeAgentActivation(worktreeId, executionHostId)
  const { sendPromptToSidebarAgentTarget: send } = appStoreActions
  const targets = useWorktreeAgentSendTargets(worktreeId)
  const onSend = useCallback(
    (key: string) => {
      void send(key)
    },
    [send]
  )
  const { toggleLineageParent: toggleLineage, toggleIdleChildGroup: toggleIdle } = expansion
  const compact = display.agentActivityDisplayMode === 'compact'
  const now = useNow(30_000, !compact)
  const desktop = useDesktopTree(worktreeId, roots, !executionHostId || executionHostId === 'local')
  const desktopTree = targets ? undefined : desktop.tree
  const visibleRoots = desktopTree?.roots ?? roots
  const context = useMemo(
    () => ({
      desktopTree,
      moveSession: desktop.moveSession,
      placements: desktop.items,
      toggleParent: desktop.toggleParent,
      worktreeId,
      agentActivityDisplayMode: display.agentActivityDisplayMode,
      showAgentModels: display.showAgentModels,
      expansion,
      focusedPaneKey,
      onActivate,
      onDismiss: dismissAgent,
      targets,
      onSend,
      toggleLineage,
      toggleIdle,
      now
    }),
    [
      desktopTree,
      desktop.moveSession,
      desktop.items,
      desktop.toggleParent,
      worktreeId,
      display.agentActivityDisplayMode,
      display.showAgentModels,
      expansion,
      focusedPaneKey,
      onActivate,
      targets,
      onSend,
      toggleLineage,
      toggleIdle,
      now
    ]
  )
  const summary = !newCardStyle && compact && visibleRoots.length > 1 && !targets
  return (
    <div
      ref={rootRef}
      className={cn(compact ? 'flex flex-col mt-1 gap-0.5' : 'flex flex-col mt-1', className)}
      onClick={stopBubble}
      onDoubleClick={stopBubble}
      onMouseDown={stopBubble}
      onPointerDown={stopBubble}
      role="tree"
      aria-label={t('auto.components.sidebar.WorktreeCardAgents.1b0a156717', 'Agents')}
      data-compact-agent-list={compact || undefined}
    >
      {!targets && <DesktopTreeControls desktop={desktop} worktreeId={worktreeId} />}
      {summary ? (
        <div
          className={cn(
            'compact-agent-summary-panel',
            expansion.compactRootListExpanded && 'compact-agent-summary-panel-expanded'
          )}
        >
          <KeyedSummary
            worktreeId={worktreeId}
            roots={visibleRoots}
            rootsFiltered={hostFiltered || visibleRoots.length !== roots.length}
            expanded={expansion.compactRootListExpanded}
            onToggle={expansion.toggleCompactRootList}
          />
          <CompactAgentExpansion expanded={expansion.compactRootListExpanded}>
            <AgentBranches
              keysToRender={visibleRoots}
              context={context}
              timerActive={expansion.compactRootListExpanded}
              root
            />
          </CompactAgentExpansion>
        </div>
      ) : (
        <AgentBranches keysToRender={visibleRoots} context={context} timerActive root />
      )}
    </div>
  )
}
const AgentBranches = React.memo(function AgentBranches({
  keysToRender,
  context,
  timerActive,
  root = false
}: {
  keysToRender: readonly string[]
  context: BranchContext
  timerActive: boolean
  root?: boolean
}) {
  const renderRow = (key: string) => (
    <AgentBranch key={key} paneKey={key} context={context} timerActive={timerActive} root={root} />
  )
  if (!root || !context.desktopTree || !context.placements.size) {
    return <>{keysToRender.map(renderRow)}</>
  }
  return (
    <>
      {[...groupRoots(keysToRender, context.placements)].map(([id, group]) => (
        <React.Fragment key={id}>
          {(group.project || group.section) && (
            <div className="truncate px-2 pt-1 text-xs font-medium text-muted-foreground">
              {[group.project, group.section].filter(Boolean).join(' / ')}
            </div>
          )}
          {group.keys.map(renderRow)}
        </React.Fragment>
      ))}
    </>
  )
})
const AgentBranch = React.memo(function AgentBranch({
  paneKey,
  context,
  timerActive,
  root
}: {
  paneKey: string
  context: BranchContext
  timerActive: boolean
  root: boolean
}) {
  const row = useWorktreeAgentRow(paneKey)
  const nativeChildren = useAgentPresentation(
    `children\0${paneKey}`,
    useCallback((p) => p.display.children(paneKey), [paneKey])
  )
  const linked = context.desktopTree?.children.get(paneKey)
  const linkedSignal = useDesktopBranchSignal(context.desktopTree, paneKey)
  const children = useMemo(
    () =>
      linked
        ? {
            ...nativeChildren,
            keys: [...nativeChildren.keys, ...linked],
            active: [...nativeChildren.active, ...linked],
            signal: linkedSignal ?? nativeChildren.signal
          }
        : nativeChildren,
    [linked, linkedSignal, nativeChildren]
  )
  const focusedDescendant = useAgentPresentation(
    `children\0${paneKey}`,
    useCallback(
      (p) => {
        const seen = new Set<string>()
        for (
          let key = context.focusedPaneKey;
          key && !seen.has(key);
          key = context.desktopTree?.parents.get(key) ?? p.row(key)?.lineage?.parentPaneKey ?? null
        ) {
          if (key === paneKey) {
            return true
          }
          seen.add(key)
        }
        return false
      },
      [context.desktopTree, context.focusedPaneKey, paneKey]
    )
  )
  const acknowledgedAt = useAppStoreEntry('acknowledgedAgentsByPaneKey', paneKey) ?? 0
  const archive = useRowArchive(paneKey)
  const t = useTranslate()
  const compact = context.agentActivityDisplayMode === 'compact',
    expanded = Boolean(context.targets) || context.expansion.expandedLineageParents.has(paneKey)
  const { desktopTree, toggleLineage, toggleParent, moveSession } = context
  const branch = useMemo(() => {
    if (!desktopTree) {
      return null
    }
    const detached = desktopTree.detached.has(paneKey)
    const canMove = detached || desktopTree.parents.has(paneKey)
    if (row?.agentType !== 'claude' || !chatPaneKeySessionId(paneKey)) {
      return null
    }
    return {
      expanded,
      detached,
      key: paneKey,
      items: context.placements,
      move: (kind: 'section' | 'project', name?: string, suggestion?: string) =>
        moveSession({ key: paneKey, kind, name, suggestion }),
      toggleChildren: linked ? () => toggleLineage(paneKey) : undefined,
      toggleParent: canMove ? () => toggleParent(paneKey) : undefined
    }
  }, [
    desktopTree,
    linked,
    expanded,
    paneKey,
    toggleLineage,
    toggleParent,
    moveSession,
    context.placements,
    row?.agentType
  ])
  if (!row) {
    return null
  }
  const hasChildren = children.keys.length > 0,
    idleExpanded = context.expansion.expandedIdleChildGroups.has(paneKey)
  const target = context.targets
    ? (context.targets.get(paneKey) ?? {
        status: 'disabled' as const,
        disabledReason: t(
          'auto.components.sidebar.WorktreeCardAgents.agentUnavailable',
          'Agent is not available'
        )
      })
    : undefined
  const common = {
    agent: row,
    showModel: context.showAgentModels,
    isUnvisited: isAgentRowUnvisited(row, acknowledgedAt),
    onActivate: context.onActivate,
    childAgentCount: hasChildren ? children.keys.length : undefined,
    childAgentsExpanded: expanded,
    collapsedChildAgentsState: hasChildren && !expanded ? children.signal : undefined,
    onToggleChildAgents:
      hasChildren && !context.targets ? () => context.toggleLineage(paneKey) : undefined,
    isFocusedPane: paneKey === context.focusedPaneKey || (!expanded && focusedDescendant),
    sendTargetStatus: target?.status,
    sendTargetDisabledReason: target?.disabledReason,
    onSendTargetClick: context.targets ? context.onSend : undefined
  }
  const childList = (
    <AgentBranchChildren
      row={row}
      childState={children}
      context={context}
      timerActive={timerActive && expanded}
      idleExpanded={idleExpanded}
    />
  )
  return (
    <div className={compact ? cn('min-w-0', root && 'ms-2') : undefined}>
      <SessionBranchContext.Provider value={branch}>
        {compact ? (
          <CompactAgentRow
            {...common}
            parentConversationDescription={
              opensClaudeParentConversation(row)
                ? t(
                    'auto.lib.claudeAgentRowView.openParentConversation',
                    'Open parent conversation'
                  )
                : undefined
            }
            cacheTimerActive={timerActive}
            onArchive={archive.onArchive}
          />
        ) : (
          <DashboardAgentRow
            {...common}
            now={context.now}
            onDismiss={archive.onArchive ?? context.onDismiss}
            dismissAs={archive.dismissAs}
            stateDotSize="sm"
            hideExpand
            hideLineageConnectors
          />
        )}
      </SessionBranchContext.Provider>
      {hasChildren ? (
        compact ? (
          <CompactAgentExpansion expanded={expanded}>
            <div className="worktree-agent-lineage-children flex flex-col gap-0.5">{childList}</div>
          </CompactAgentExpansion>
        ) : (
          <Collapse open={expanded}>
            <div className="worktree-agent-lineage-children">{childList}</div>
          </Collapse>
        )
      ) : null}
    </div>
  )
})
const AgentBranchChildren = React.memo(
  function AgentBranchChildren({
    row,
    childState: children,
    context,
    timerActive,
    idleExpanded
  }: {
    row: AgentRow
    childState: AgentChildren
    context: BranchContext
    timerActive: boolean
    idleExpanded: boolean
  }) {
    const compact = context.agentActivityDisplayMode === 'compact',
      active = context.targets ? children.keys : children.active,
      idle = context.targets ? [] : children.idle
    return (
      <>
        <AgentBranches keysToRender={active} context={context} timerActive={timerActive} />
        {idle.length > 0 ? (
          <>
            <IdleChildAgentGroupRow
              count={idle.length}
              expanded={idleExpanded}
              onToggle={() => context.toggleIdle(row.paneKey)}
              layout={compact ? 'compact' : 'full'}
              ariaLevel={(row.lineage?.depth ?? 0) + 2}
            />
            {compact ? (
              <CompactAgentExpansion expanded={idleExpanded}>
                <AgentBranches
                  keysToRender={idle}
                  context={context}
                  timerActive={timerActive && idleExpanded}
                />
              </CompactAgentExpansion>
            ) : (
              <Collapse open={idleExpanded}>
                <AgentBranches
                  keysToRender={idle}
                  context={context}
                  timerActive={timerActive && idleExpanded}
                />
              </Collapse>
            )}
          </>
        ) : null}
      </>
    )
  },
  (before, after) =>
    before.row.paneKey === after.row.paneKey &&
    before.row.lineage === after.row.lineage &&
    before.childState === after.childState &&
    before.context === after.context &&
    before.timerActive === after.timerActive &&
    before.idleExpanded === after.idleExpanded
)
