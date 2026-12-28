import type { WorkspaceSessionPartitionId } from '../../../shared/workspace-session/teammate-homes-session-partition'
import { hasClosedTerminalTabRecord } from '../../../shared/workspace-layout/terminal-surfaces/closed-terminal-tab-tombstones'
import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import type {
  TerminalLeafMoveRequest,
  TerminalLeafMoveResult
} from '../../../shared/workspace-layout/terminal-topology/terminal-leaf-move'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import type {
  CommandOf,
  LayoutApplyOutcome,
  LayoutCommand,
  LayoutRefusalCode
} from '../../../shared/workspace-layout/workspace-layout-command-types'
import {
  admitPaneToSession,
  withdrawPaneFromSession,
  type PaneLayoutChange,
  type TerminalPaneAdmission,
  type TerminalPaneAdmissionOutcome
} from './pane-admission/terminal-pane-admission'
import { startSpan } from '../../observability/tracer'
import {
  currentWindowWriteAttribution,
  windowWriteTraceAttributes
} from '../../observability/window-write-attribution'
import {
  terminalSurfaceCloseMutation,
  type TerminalSurfaceCloseCommit
} from '../../runtime/terminal/surface/terminal-surface-close'
import type {
  BatchableDurableProfileStateMutation,
  DurableProfileStateMutation,
  StoreRuntimeState
} from '../loading-store/store-runtime-state'
import type { HeldLayouts } from '../loading-store/workspace-sessions/held-layouts'
import type { SessionHostPartitionOperations } from '../loading-store/workspace-sessions/session-host-partitions'
import { planTerminalLeafMove, writeMovedLeafProfileRecords } from './pane-moves/terminal-leaf-move'
import { writeRestorable } from './command-application/restorable-write'
import { assignWorkspaceSessionPartition } from './pane-ownership/terminal-topology-membership'
import {
  commitLayoutCommand,
  commitLayoutCommandsAcrossPartitions,
  commitWindowPaneDetach,
  keepFrozen,
  type LayoutCommandRun
} from './command-application/layout-command-commit'
import {
  fencedIfLayoutOwner,
  layoutCommandFence,
  partitionsFence
} from './pane-ownership/closed-pane-binding-fence'

/** Binding writes already have their own persistence.pty-binding span. */
type TerminalTopologyCommitKind =
  | 'close_leaf'
  | 'close_tab'
  | 'move_leaf'
  | 'admit_pane'
  | 'withdraw_pane'
  | 'apply_layout'

export function closeLeafOrTab(
  commit: TerminalSurfaceCloseCommit
): () => DurableProfileStateMutation<Error | undefined> {
  return traced(
    commit.target.kind === 'pane' ? 'close_leaf' : 'close_tab',
    // Fence late spawns against resurrecting closed panes.
    fencedIfLayoutOwner(
      () => ({ sessions: commit, fences: true }),
      terminalSurfaceCloseMutation(commit)
    ),
    // Refusals must contain fixed codes, never IDs.
    (refusal) => refusal?.message
  )
}

export function moveLeaf(
  request: TerminalLeafMoveRequest,
  context: TerminalTopologyCommitContext,
  admit?: () => boolean
): () => BatchableDurableProfileStateMutation<TerminalLeafMoveResult> {
  return traced(
    'move_leaf',
    (): BatchableDurableProfileStateMutation<TerminalLeafMoveResult> =>
      admit && !admit()
        ? { value: { status: 'refused', reason: 'pty_mismatch' }, persist: false }
        : commitLeafMove(request, context),
    (result) => (result.status === 'refused' ? result.reason : undefined)
  )
}

/** Persist pane, tab-bar and group membership before starting the terminal. */
export function admitPane(
  hostId: WorkspaceSessionPartitionId,
  admission: TerminalPaneAdmission,
  context: TerminalTopologyCommitContext
): () => BatchableDurableProfileStateMutation<TerminalPaneAdmissionOutcome> {
  return traced(
    'admit_pane',
    // Explicit recreation under the same ID lifts the old pane fence.
    fencedIfLayoutOwner(
      () => partitionsFence([hostId], context.getSession, false),
      () => {
        // A legacy reattach can land outside the partition that recorded the tab's close.
        if (
          admission.type === 'createTerminalTab' &&
          context
            .hostIds()
            .some((id) =>
              hasClosedTerminalTabRecord(
                context.getSession(id).closedTerminalTabTombstonesByTabId,
                admission.tabId,
                admission.workspace
              )
            )
        ) {
          return { value: 'tab_closed', persist: false, writtenHostIds: [] }
        }
        return commitPaneChange(
          hostId,
          admitPaneToSession(hostId, context.getSession(hostId), admission, {
            autoEqualizePanes: context.autoEqualizePanes
          }),
          context
        )
      }
    ),
    (outcome) => (outcome === 'admitted' || outcome === 'exists' ? undefined : outcome)
  )
}

/** Remove failed-start admissions so failed creates leave no empty tabs. */
export function withdrawPane(
  hostId: WorkspaceSessionPartitionId,
  pane: CommandOf<'closePane'>,
  context: TerminalTopologyCommitContext
): () => BatchableDurableProfileStateMutation<LayoutRefusalCode | null> {
  return traced(
    'withdraw_pane',
    // Fence late spawns against resurrecting withdrawn panes.
    fencedIfLayoutOwner(
      () => partitionsFence([hostId], context.getSession, true),
      () =>
        commitPaneChange(
          hostId,
          withdrawPaneFromSession(hostId, context.getSession(hostId), pane, {
            autoEqualizePanes: context.autoEqualizePanes
          }),
          context
        )
    ),
    (code) => code ?? undefined
  )
}

/** Apply to all holders, routed first; its result is the reply and its refusal prevents all writes. */
export function applyLayout(
  hostIds: readonly WorkspaceSessionPartitionId[],
  command: LayoutCommand,
  context: TerminalTopologyCommitContext,
  run: LayoutCommandRun = {}
): () => BatchableDurableProfileStateMutation<LayoutApplyOutcome> {
  return traced(
    'apply_layout',
    fencedIfLayoutOwner(
      () => layoutCommandFence(command.type, hostIds, context.getSession),
      () =>
        command.type === 'movePaneToNewTab' && command.windowDetach
          ? commitWindowPaneDetach(
              hostIds,
              { ...command, windowDetach: command.windowDetach },
              context,
              run
            )
          : commitLayoutCommand(hostIds, command, context, run)
    ),
    (outcome) => (outcome.ok ? undefined : outcome.code)
  )
}

export function applyEditorFileRenamesInPartitions(
  batches: readonly {
    hostId: WorkspaceSessionPartitionId
    command: CommandOf<'renameEditorFiles'>
  }[],
  context: TerminalTopologyCommitContext
): () => BatchableDurableProfileStateMutation<LayoutApplyOutcome> {
  return traced(
    'apply_layout',
    () => commitLayoutCommandsAcrossPartitions(batches, context),
    (outcome) => (outcome.ok ? undefined : outcome.code)
  )
}

/** Trace admission through mutation with fixed refusal codes; exclude pane/PTY IDs and paths. */
export function traced<T>(
  kind: TerminalTopologyCommitKind,
  mutate: () => BatchableDurableProfileStateMutation<T>,
  refusalOf: (value: T) => string | undefined
): () => BatchableDurableProfileStateMutation<T>
export function traced<T>(
  kind: TerminalTopologyCommitKind,
  mutate: () => DurableProfileStateMutation<T>,
  refusalOf: (value: T) => string | undefined
): () => DurableProfileStateMutation<T>
export function traced<T>(
  kind: TerminalTopologyCommitKind,
  mutate: () => DurableProfileStateMutation<T>,
  refusalOf: (value: T) => string | undefined
): () => DurableProfileStateMutation<T> {
  return () => {
    const span = startSpan('persistence.terminal-topology', {
      attributes: {
        kind: 'persistence',
        'topology.kind': kind,
        ...windowWriteTraceAttributes(currentWindowWriteAttribution())
      }
    })
    let result: DurableProfileStateMutation<T>
    // Trace failures must not be classified as mutation failures.
    try {
      result = mutate()
    } catch (error) {
      span.setAttribute('topology.outcome', 'threw')
      span.fail(error instanceof Error ? error : String(error))
      throw error
    }
    const refusal = refusalOf(result.value)
    if (refusal !== undefined) {
      span.setAttribute('topology.outcome', 'refused')
      span.setAttribute('topology.refusal', refusal)
    } else {
      span.setAttribute('topology.outcome', result.persist === false ? 'noop' : 'committed')
    }
    span.end()
    return result
  }
}

type TopologyState = Pick<
  PersistedState,
  'workspaceSession' | 'workspaceSessionsByHostId' | 'ui' | 'sshRemotePtyLeases'
>

export type TerminalTopologyCommitContext = {
  state: TopologyState
  hostIds: () => WorkspaceSessionPartitionId[]
  getSession: (hostId: WorkspaceSessionPartitionId) => WorkspaceSessionState
  markDirty: (
    domain: 'workspaceSession' | 'workspaceSessionsByHostId' | 'ui' | 'sshRemotePtyLeases'
  ) => void
  /** Omitted when commits do not change in-memory editor views. */
  heldLayouts?: HeldLayouts
  autoEqualizePanes?: boolean
}

export function topologyCommitContext({
  runtime,
  sessions
}: {
  runtime: Pick<StoreRuntimeState, 'state' | 'changes'> &
    Partial<Pick<StoreRuntimeState, 'heldLayouts'>>
  sessions: Pick<
    SessionHostPartitionOperations,
    'getAllWorkspaceSessionPartitionIds' | 'getWorkspaceSession'
  >
}): TerminalTopologyCommitContext {
  return {
    state: runtime.state,
    hostIds: () => sessions.getAllWorkspaceSessionPartitionIds(),
    getSession: (hostId) => sessions.getWorkspaceSession(hostId),
    markDirty: (domain) => runtime.changes.markDomains(domain),
    heldLayouts: runtime.heldLayouts,
    autoEqualizePanes: runtime.state.settings.terminalAutoEqualizePanes
  }
}

function commitLeafMove(
  request: TerminalLeafMoveRequest,
  context: TerminalTopologyCommitContext
): BatchableDurableProfileStateMutation<TerminalLeafMoveResult> {
  const { state } = context
  const planned = planTerminalLeafMove(
    context.hostIds().map((hostId) => ({ hostId, session: context.getSession(hostId) })),
    request,
    context.autoEqualizePanes
  )
  if (planned.sessions.length === 0) {
    return { value: planned.result, persist: false, writtenHostIds: [] }
  }
  const restores = planned.sessions.map(({ hostId, session }) =>
    writeRestorable(
      () => context.getSession(hostId),
      (value) => context.markDirty(assignWorkspaceSessionPartition(state, hostId, value)),
      keepFrozen(hostId, session, context)
    )
  )
  restores.push(...writeMovedLeafProfileRecords(request, context))
  return {
    value: planned.result,
    rollback: () => restores.forEach((restore) => restore())
  }
}

function commitPaneChange<T>(
  hostId: WorkspaceSessionPartitionId,
  change: PaneLayoutChange<T>,
  context: TerminalTopologyCommitContext
): BatchableDurableProfileStateMutation<T> {
  if (!change.session) {
    return { value: change.value, persist: false, writtenHostIds: [] }
  }
  const restore = writeRestorable(
    () => context.getSession(hostId),
    (value) => context.markDirty(assignWorkspaceSessionPartition(context.state, hostId, value)),
    keepFrozen(hostId, change.session, context)
  )
  return {
    value: change.value,
    rollback: restore,
    writtenHostIds: [hostId],
    ...(change.workspaces ? { writtenWorkspaces: new Map([[hostId, change.workspaces]]) } : {})
  }
}
