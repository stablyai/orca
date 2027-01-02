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
import { useRowArchive } from '../../threads/unified/use-row-archive'
import { KeyedSummary } from './worktree-card-agent-keyed-summary'
import { isAgentRowUnvisited } from './worktree-card-agent-ack-inputs'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { useWorktreeAgentDisplay } from './use-worktree-agent-display'
import { cn } from '@/lib/class-names'
import { useFocusedAgentPaneKey } from './focused-agent-row-highlight'
import { CompactAgentExpansion } from './worktree-card-compact-agents'
import { CompactAgentRow } from './worktree-card-compact-agent-row'
import { ThreadAgentRow, type ThreadRowLook } from './worktree-card-thread-row'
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
import { useNativeChatSessionHasDraft } from '@/components/native-chat/drafts/use-native-chat-session-has-draft'
import { useAgentElsewhereLabel } from '../../use-agent-elsewhere-label'
import { closeAgentRow } from './close-agent-row'
import { useBotForChatTab } from '@/lib/bots/workspaces/bot-workspace'
import { workspaceHomeSessionId } from '#shared/bots/work/workspace-agent-resolution'
import { chatPaneKey } from '#shared/agent-session/view/structured-agent-session-projection'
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
  const { roots, hostFiltered } = useCardAgentRoots(worktreeId, executionHostId)
  return roots.length ? (
    <WorktreeCardAgentsGate
      worktreeId={worktreeId}
      executionHostId={executionHostId}
      newCardStyle={newCardStyle}
      roots={roots}
      hostFiltered={hostFiltered}
      className={className}
    />
  ) : null
})

/** The agents a card lists, without the ones they started. */
export function useCardAgentRoots(worktreeId: string, executionHostId?: ExecutionHostId) {
  const allRoots = useAgentPresentation(
    `roots\0${worktreeId}`,
    useCallback((p) => p.display.roots(worktreeId), [worktreeId])
  )
  const roots = useUnarchivedAgentKeys(
    worktreeId,
    useHostRootKeys(worktreeId, executionHostId, allRoots)
  )
  return { roots, hostFiltered: roots !== allRoots }
}

/** The same agents as cards of their own, for a shared folder that has no card. */
export function ThreadAgentRows({
  look,
  roots
}: {
  look: ThreadRowLook
  roots: readonly string[]
}): React.JSX.Element {
  const { id, hostId } = look.card.worktree
  return (
    <WorktreeCardAgentsBody
      worktreeId={id}
      executionHostId={hostId}
      display={useWorktreeAgentDisplay()}
      expansion={useWorktreeAgentExpansionState(id, hostId)}
      roots={roots}
      hostFiltered={false}
      threads={look}
    />
  )
}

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
  threads,
  className
}: Props & {
  display: ReturnType<typeof useWorktreeAgentDisplay>
  expansion: ReturnType<typeof useWorktreeAgentExpansionState>
  rootRef?: React.RefObject<HTMLDivElement | null>
  roots: readonly string[]
  hostFiltered: boolean
  threads?: ThreadRowLook
}) {
  const t = useTranslate()
  const focusedPaneKey = useFocusedAgentPaneKey(worktreeId)
  const homeSessionId = workspaceHomeSessionId(
    useBotForChatTab(worktreeId, executionHostId),
    worktreeId
  )
  const homePaneKey = homeSessionId ? chatPaneKey(homeSessionId) : null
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
  const context = useMemo(
    () => ({
      worktreeId,
      hostId: executionHostId,
      agentActivityDisplayMode: display.agentActivityDisplayMode,
      showAgentModels: display.showAgentModels,
      expansion,
      focusedPaneKey,
      homePaneKey,
      onActivate,
      onDismiss: (paneKey: string) => closeAgentRow(worktreeId, paneKey),
      targets,
      onSend,
      toggleLineage,
      toggleIdle,
      now,
      threads
    }),
    [
      worktreeId,
      executionHostId,
      display.agentActivityDisplayMode,
      display.showAgentModels,
      expansion,
      focusedPaneKey,
      homePaneKey,
      onActivate,
      targets,
      onSend,
      toggleLineage,
      toggleIdle,
      now,
      threads
    ]
  )
  const summary = !threads && !newCardStyle && compact && roots.length > 1 && !targets
  return (
    <div
      ref={rootRef}
      className={cn(
        'flex flex-col',
        threads ? 'gap-1.5' : compact ? 'mt-1 gap-0.5' : 'mt-1',
        className
      )}
      onClick={stopBubble}
      onDoubleClick={stopBubble}
      onMouseDown={stopBubble}
      onPointerDown={stopBubble}
      role="tree"
      aria-label={t('auto.components.sidebar.WorktreeCardAgents.1b0a156717', 'Agents')}
      data-compact-agent-list={(compact && !threads) || undefined}
    >
      {summary ? (
        <div
          className={cn(
            'compact-agent-summary-panel',
            expansion.compactRootListExpanded && 'compact-agent-summary-panel-expanded'
          )}
        >
          <KeyedSummary
            worktreeId={worktreeId}
            executionHostId={executionHostId}
            roots={roots}
            hostFiltered={hostFiltered}
            expanded={expansion.compactRootListExpanded}
            onToggle={expansion.toggleCompactRootList}
          />
          <CompactAgentExpansion expanded={expansion.compactRootListExpanded}>
            <AgentBranches
              keysToRender={roots}
              context={context}
              timerActive={expansion.compactRootListExpanded}
              root
            />
          </CompactAgentExpansion>
        </div>
      ) : (
        <AgentBranches keysToRender={roots} context={context} timerActive root />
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
  return (
    <>
      {keysToRender.map((key) => (
        <AgentBranch
          key={key}
          paneKey={key}
          context={context}
          timerActive={timerActive}
          root={root}
        />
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
  const children = useAgentPresentation(
    `children\0${paneKey}`,
    useCallback((p) => p.display.children(paneKey), [paneKey])
  )
  const focusedDescendant = useAgentPresentation(
    `children\0${paneKey}`,
    useCallback(
      (p) => {
        const seen = new Set<string>()
        for (
          let key = context.focusedPaneKey;
          key && !seen.has(key);
          key = p.row(key)?.lineage?.parentPaneKey ?? null
        ) {
          if (key === paneKey) {
            return true
          }
          seen.add(key)
        }
        return false
      },
      [context.focusedPaneKey, paneKey]
    )
  )
  const acknowledgedAt = useAppStoreEntry('acknowledgedAgentsByPaneKey', paneKey) ?? 0
  const hasDraft = useNativeChatSessionHasDraft(
    paneKey,
    timerActive && row !== undefined && row.rowSource !== 'subagent' && !(root && context.threads),
    row?.entry.observation?.origin === 'title'
  )
  const archive = useRowArchive(paneKey, Boolean(row?.entry.orchestration))
  // A sub-agent's row speaks for its parent's session.
  const elsewhereLabel = useAgentElsewhereLabel(
    row?.rowSource === 'subagent' ? null : row?.entry,
    context.worktreeId,
    context.hostId
  )
  const t = useTranslate()
  if (!row) {
    return null
  }
  const compact = context.agentActivityDisplayMode === 'compact',
    expanded = Boolean(context.targets) || context.expansion.expandedLineageParents.has(paneKey)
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
  const threads = root ? context.threads : undefined
  const common = {
    agent: row,
    executionHostId: context.hostId,
    showModel: context.showAgentModels,
    elsewhereLabel,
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
  const parentConversationDescription = opensClaudeParentConversation(row)
    ? t('auto.lib.claudeAgentRowView.openParentConversation', 'Open parent conversation')
    : undefined
  const childBranches = compact ? (
    <CompactAgentExpansion expanded={expanded}>
      <div className="worktree-agent-lineage-children flex flex-col gap-0.5">{childList}</div>
    </CompactAgentExpansion>
  ) : (
    <Collapse open={expanded}>
      <div className="worktree-agent-lineage-children">{childList}</div>
    </Collapse>
  )
  return (
    <div className={threads ? 'min-w-0' : compact ? cn('min-w-0', root && 'ms-2') : undefined}>
      {threads ? (
        <ThreadAgentRow
          {...common}
          look={threads}
          // The row stands for its sub-agents too, as the folder's card did.
          isFocusedPane={paneKey === context.focusedPaneKey || focusedDescendant}
          parentConversationDescription={parentConversationDescription}
          onArchive={archive.onArchive}
          archiveRunning={archive.dismissAs === 'running'}
        />
      ) : compact ? (
        <CompactAgentRow
          {...common}
          hasDraft={hasDraft}
          parentConversationDescription={parentConversationDescription}
          cacheTimerActive={timerActive}
          onArchive={archive.onArchive}
          archiveRunning={archive.dismissAs === 'running'}
        />
      ) : (
        <DashboardAgentRow
          {...common}
          hasDraft={hasDraft}
          now={context.now}
          onDismiss={archive.onArchive ?? context.onDismiss}
          dismissAs={
            archive.dismissAs === 'dismiss' && paneKey === context.homePaneKey
              ? 'none'
              : archive.dismissAs
          }
          stateDotSize="sm"
          hideExpand
          hideLineageConnectors
        />
      )}
      {hasChildren ? (
        threads ? (
          <div className="ps-5 pe-1">
            <div data-compact-agent-list={compact || undefined}>{childBranches}</div>
          </div>
        ) : (
          childBranches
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
