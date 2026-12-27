import type { AgentStatusOrchestrationContext } from '../../../../shared/agent-status/contracts/agent-status-types'
import { creatorFirstParent, crewTaskDisplay } from './crew-rules'
import {
  isEquivalentPaneKey,
  parsePaneKey
} from '../../../../shared/workspace-layout/stable-pane-id'
import type { OrchestrationProjectionReads } from './orchestration-projection-view'
import { buildWorkerAttentionContext } from '../workers/reports/worker-attention-context'
import { worktreeIdsEqual } from '../../../../shared/worktree/id'
import type { createOrchestrationProjectionScope } from './runtime-agent-orchestration-scope'
import { currentRunCoordinatorOrcaSessionId } from '../db/runs/run-coordinator-orca-session'
import type { DispatchContextRow } from '../db/orchestration-records'
import type {
  DispatchProjectionOptions,
  RuntimeAgentOrchestrationDependencies
} from './runtime-agent-orchestration-projection'

type ProjectionScope = ReturnType<typeof createOrchestrationProjectionScope>
type OwningRun = ReturnType<ProjectionScope['run']>
type ProjectedTask = ReturnType<ProjectionScope['task']>
/** Where a party's row is; a chat has a pane but no terminal handle. */
type CrewParty = { handle?: string; paneKey?: string }

/** The active legacy Run, only while this dispatch is live and both ends share a workspace. */
function activeLegacyRunFor(
  deps: RuntimeAgentOrchestrationDependencies,
  dispatch: DispatchContextRow,
  handle: string,
  db: OrchestrationProjectionReads | null,
  owningRun: OwningRun
) {
  if (
    owningRun?.legacy !== 1 ||
    (dispatch.status !== 'pending' && dispatch.status !== 'dispatched')
  ) {
    return undefined
  }
  const activeRun = db?.coordinatorRuns.getActiveCoordinatorRun()
  if (!activeRun) {
    return undefined
  }
  const handleWorktreeId = deps.getWorktreeId(handle)
  const coordinatorWorktreeId = deps.getWorktreeId(activeRun.coordinator_handle)
  return handleWorktreeId &&
    coordinatorWorktreeId &&
    worktreeIdsEqual(coordinatorWorktreeId, handleWorktreeId)
    ? activeRun
    : undefined
}

/** Durable Run membership identifies the creator; live incarnation/handle checks only decide mutation authority. */
function createdWithinRun(
  task: NonNullable<ProjectedTask>,
  creatorPaneKey: string,
  owningRun: OwningRun,
  scope: ProjectionScope
): boolean {
  const paneRuns = scope.paneRuns(creatorPaneKey)
  if (owningRun?.legacy !== 0 || task.created_by_run_generation !== owningRun.consumer_generation) {
    return false
  }
  if (paneRuns.length > 0) {
    return paneRuns.some(
      (run) => run.id === owningRun.id && run.consumer_generation === task.created_by_run_generation
    )
  }
  return Boolean(
    task.creator_dispatch_id &&
    task.creator_dispatch_run_id === owningRun.id &&
    task.creator_dispatch_pane_key &&
    task.creator_dispatch_process_incarnation === task.created_by_process_incarnation &&
    parsePaneKey(task.creator_dispatch_pane_key)?.leafId === parsePaneKey(creatorPaneKey)?.leafId
  )
}

/** The terminal that created this task in the same Run, by its live pane while still the same process. */
function terminalCreatorOf(
  deps: RuntimeAgentOrchestrationDependencies,
  task: ProjectedTask,
  owningRun: OwningRun,
  scope: ProjectionScope
): { handle: string | null; paneKey: string } | undefined {
  if (!task?.created_by_pane_key) {
    return undefined
  }
  const creatorPaneKey = task.created_by_pane_key
  const handle = deps.getHandleForPaneKey(creatorPaneKey)
  const authority = handle ? deps.getDispatchAuthority(handle) : null
  if (!createdWithinRun(task, creatorPaneKey, owningRun, scope)) {
    return undefined
  }
  const livePaneKey =
    authority && authority.processIncarnation === task.created_by_process_incarnation
      ? authority.paneKey
      : null
  return {
    handle,
    paneKey:
      livePaneKey && isEquivalentPaneKey(creatorPaneKey, livePaneKey) ? livePaneKey : creatorPaneKey
  }
}

/** The creator's row, unless it is this worker's own or has nothing left to nest under. */
function nestableCreator(
  creator: CrewParty | undefined,
  creatorIsChat: boolean,
  self: { handle: string; paneKey: string | undefined }
): CrewParty | undefined {
  if (!creator || !(creator.handle || (creatorIsChat && creator.paneKey))) {
    return undefined
  }
  const isSelf =
    creator.handle === self.handle || (self.paneKey && creator.paneKey === self.paneKey)
  return isSelf ? undefined : creator
}

export function composeOrchestrationDispatch(
  deps: RuntimeAgentOrchestrationDependencies,
  dispatch: DispatchContextRow,
  handle: string,
  db: OrchestrationProjectionReads | null,
  options: DispatchProjectionOptions,
  scope: ProjectionScope
): AgentStatusOrchestrationContext {
  const { paneKey, evidence, deferAttention = false } = options
  const session = options.observeSession?.(dispatch)
  const task = scope.task(dispatch.task_id, dispatch.run_id)
  const display = crewTaskDisplay(task)
  const owningRun =
    task?.run_id && task.run_id === dispatch.run_id ? scope.run(dispatch.run_id) : undefined
  const legacyRun = activeLegacyRunFor(deps, dispatch, handle, db, owningRun)
  const coordinatorHandle = owningRun?.coordinator_handle ?? legacyRun?.coordinator_handle
  const orchestrationRunId = owningRun?.legacy === 0 ? owningRun.id : legacyRun?.id
  const terminalCreator = terminalCreatorOf(deps, task, owningRun, scope)
  const selfSession = dispatch.assignee_orca_session_id
  const selfPane = selfSession ? scope.resolve(selfSession) : paneKey
  // Closing the terminal unbinds the Run, but does not turn its dispatched chat into an owner's chat.
  const workerOfClosedCoordinator = Boolean(
    selfSession &&
    owningRun?.legacy === 0 &&
    !owningRun.coordinator_handle &&
    !owningRun.coordinator_pane_key &&
    !owningRun.coordinator_orca_session_id &&
    owningRun.consumer_generation === dispatch.consumer_generation + 1 &&
    !dispatch.creator_orca_session_id &&
    dispatch.creator_handle &&
    dispatch.creator_pane_key &&
    task &&
    task.created_by_terminal_handle === dispatch.creator_handle &&
    task.created_by_pane_key === dispatch.creator_pane_key &&
    task.created_by_run_generation === dispatch.consumer_generation
  )
  const coordinatorSession =
    owningRun?.legacy === 0 ? currentRunCoordinatorOrcaSessionId(owningRun) : null
  // Why: a chat party nests by its visible row; its handle and minted pane key match no row.
  const coordinator: CrewParty = coordinatorSession
    ? { paneKey: scope.resolve(coordinatorSession) }
    : scope.resolveTerminal(
        coordinatorHandle,
        owningRun?.legacy === 0 ? owningRun.coordinator_pane_key : null
      )
  const creatorSession =
    dispatch.creator_orca_session_id && dispatch.creator_orca_session_id !== selfSession
      ? dispatch.creator_orca_session_id
      : null
  const creator: CrewParty | undefined = creatorSession
    ? { paneKey: scope.resolve(creatorSession) }
    : terminalCreator && scope.resolveTerminal(terminalCreator.handle, terminalCreator.paneKey)
  const coordinatorIsSelf =
    coordinator.handle === handle ||
    (coordinatorSession !== null && coordinatorSession === selfSession) ||
    (paneKey !== undefined && coordinator.paneKey !== undefined && coordinator.paneKey === paneKey)
  // Why: a creator whose pane is gone still has a coordinator to nest under.
  const parent =
    creatorFirstParent(
      nestableCreator(creator, creatorSession !== null, { handle, paneKey: selfPane }),
      coordinator,
      coordinatorIsSelf || coordinator.paneKey === selfPane
    ) ?? {}
  const attention =
    !deferAttention && db && typeof db.terminalListing.getWorkerAttentionFacts === 'function'
      ? buildWorkerAttentionContext({ db, dispatch, task, evidence, session, now: scope.now })
      : undefined
  return {
    taskId: dispatch.task_id,
    dispatchId: dispatch.id,
    dispatchStatus: dispatch.status,
    ...(display.taskTitle ? { taskTitle: display.taskTitle } : {}),
    ...(display.displayName ? { displayName: display.displayName } : {}),
    ...(parent.handle ? { parentTerminalHandle: parent.handle } : {}),
    ...(parent.paneKey ? { parentPaneKey: parent.paneKey } : {}),
    ...(workerOfClosedCoordinator ? { workerOfClosedCoordinator: true } : {}),
    ...(coordinator.handle ? { coordinatorHandle: coordinator.handle } : {}),
    ...(orchestrationRunId ? { orchestrationRunId } : {}),
    ...(attention ? { attention } : {})
  }
}
