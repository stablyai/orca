import type { DispatchContextRow, TaskRow, WorkerDispatchRow } from '../orchestration-records'
import { OrchestrationError } from '../../orchestration-error'
import { ensureMutationReceiptCapacity } from '../mutation-receipts/mutation-receipt-capacity'
import { ORCHESTRATION_CONTRACT_VERSION as CURRENT_CONTRACT_VERSION } from '../../../../../shared/orchestration/orchestration-runtime-capabilities'
import { generateId } from '../generated-id'
import type { OrchestrationDb } from '../orchestration-db'
import { insertStartingDispatchContextRow } from '../dispatch-row-writer'
import { recordedCreatorIdentity, type DispatchCreator } from '../dispatch-depth'
import { canonicalOrcaSessionId } from '../../addressing/session-lineage/canonical-orca-session-id'
import { transitionLifecycleWithDb } from '../lifecycle-transition'
import { taskNotFoundError } from '../../coordinator/dispatch/task-dispatch-refusal'
import { claimTaskForStart } from '../tasks/task-start-claim'
import {
  assertWorkerFollowUpUnclaimed,
  takeFollowUpMail
} from '../dispatch-context/worker-follow-up-lineage'
import {
  requireRetainedWorkerTerminal,
  type RetainedWorkerAuthority
} from '../worker-terminal/worker-terminal-transfer'
import { RETAINED_CHAT_BEFORE_BRIEF_STAGE } from './restart-cut-worker-start'

export function createStartingWorkerDispatch(
  this: OrchestrationDb,
  params: {
    taskId?: string
    taskSpec?: string
    /** The paired coordinator's ID for this Task: an existing one is reopened, else the new one takes it. */
    adoptTaskId?: string
    taskRunId?: string
    taskCreatedByTerminalHandle?: string
    taskCreatedByPaneKey?: string
    taskCreatedByProcessIncarnation?: string
    taskCreatedByRunGeneration?: number
    taskTitle?: string
    taskDeps?: string[]
    taskParentId?: string
    startOptions: unknown
    launchTokenHash?: string
    retryOf?: string
    runtimeEpoch?: string
    federation?: {
      environmentId: string
      environmentName: string
      peerFingerprint: string
      protocolVersion: number
    }
    mutationReceipt?: {
      callerFingerprint: string
      requestId: string
      method: string
      payloadHash: string
    }
    /** Who is dispatching, for nesting depth. Required so a new caller must decide. */
    creator: DispatchCreator
    maxDepth: number
    /** A worker's own Dispatch that authorized this helper; it must still be the creator here. */
    requiredCreatorDispatchId?: string
    /** The settled Dispatch whose worker this follow-up continues; only one follow-up claims it. */
    followUpOf?: string
    retainedChat?: { authority: RetainedWorkerAuthority; worktreeId: string; effects: unknown[] }
    /** Another mutation's pending receipt (a send's follow-up), told what this start accepted. */
    acceptedBy?: { callerFingerprint: string; requestId: string }
    /** The Dispatch whose unread mail this follow-up's Task tells it to check, moved to it in the claim. */
    takesMailOf?: string
    /** What the creator started it for; a retry or follow-up without one keeps its earlier start's. */
    originRef?: string
    /** The question it was started to answer; a retry or follow-up without one keeps its earlier start's. */
    forMessageId?: string
    /** Its worker, and the workers under it, start as chats; a retry or follow-up keeps its earlier start's. */
    chatLineage?: boolean
  }
): { dispatch: DispatchContextRow; worker: WorkerDispatchRow; task: TaskRow } {
  this.db.exec('BEGIN IMMEDIATE')
  try {
    if (params.followUpOf) {
      assertWorkerFollowUpUnclaimed(this, params.followUpOf)
    }
    const retained = params.retainedChat
    if (retained) {
      requireRetainedWorkerTerminal(this, retained.authority, retained.worktreeId)
    }
    if (params.mutationReceipt) {
      const receipt = params.mutationReceipt
      const existing = this.getMutationReceipt(receipt.callerFingerprint, receipt.requestId)
      if (existing) {
        if (existing.method !== receipt.method || existing.payload_hash !== receipt.payloadHash) {
          throw new OrchestrationError(
            'request_mismatch',
            `Mutation request ${receipt.requestId} was already used with different input.`
          )
        }
        throw new OrchestrationError(
          'operation_unknown',
          `Mutation ${receipt.requestId} already has a durable acceptance record.`
        )
      }
      ensureMutationReceiptCapacity(this.db)
      this.db
        .prepare(
          `INSERT INTO mutation_receipts (
             caller_fingerprint, request_id, method, payload_hash, state
           ) VALUES (?, ?, ?, ?, 'pending')`
        )
        .run(receipt.callerFingerprint, receipt.requestId, receipt.method, receipt.payloadHash)
    }
    const adopted = params.adoptTaskId ? this.getTask(params.adoptTaskId) : undefined
    if (adopted && !params.retryOf) {
      reopenSettledAdoptedTask(this, adopted, params.taskRunId)
    }
    const task = params.taskId
      ? this.getTask(params.taskId)
      : adopted
        ? this.getTask(adopted.id)
        : params.taskSpec
          ? this.createTask({
              id: params.adoptTaskId,
              spec: params.taskSpec,
              taskTitle: params.taskTitle,
              deps: params.taskDeps,
              parentId: params.taskParentId,
              createdByTerminalHandle: params.taskCreatedByTerminalHandle,
              createdByPaneKey: params.taskCreatedByPaneKey,
              createdByProcessIncarnation: params.taskCreatedByProcessIncarnation,
              createdByRunGeneration: params.taskCreatedByRunGeneration,
              runId: params.taskRunId
            })
          : undefined
    if (!task) {
      // An inline spec already creates its Task; missing rows here imply an explicit id.
      const taskId = params.taskId ?? ''
      throw taskNotFoundError(`Task ${taskId} was not found.`, { taskId })
    }
    const peerRun = this.getPeerRun(task.run_id)
    if (peerRun?.state === 'closed') {
      // Starts, follow-ups and helpers alike: its coordinator cancelled it.
      throw new OrchestrationError(
        'run_not_found',
        `Run ${task.run_id} was cancelled by ${peerRun.home_label}. No effects were applied.`,
        { effectsApplied: false }
      )
    }
    const { priorFailures } = claimTaskForStart(this, task, { retryOf: params.retryOf })

    const id = generateId('ctx')
    const creatorDispatchId = this.resolveCreatorDispatchId(params.creator)
    if (
      params.requiredCreatorDispatchId !== undefined &&
      creatorDispatchId !== params.requiredCreatorDispatchId
    ) {
      throw new OrchestrationError(
        'consumer_fenced',
        `Dispatch ${params.requiredCreatorDispatchId} is no longer this caller's active work, so it cannot start a helper.`,
        { effectsApplied: false }
      )
    }
    if (creatorDispatchId && this.isWorkerStopRequested(creatorDispatchId)) {
      throw new OrchestrationError(
        'consumer_fenced',
        `Dispatch ${creatorDispatchId} is being stopped, so it cannot start a helper.`,
        { effectsApplied: false }
      )
    }
    const accepting = params.mutationReceipt ?? params.acceptedBy
    if (accepting) {
      this.db
        .prepare(
          `UPDATE mutation_receipts
           SET receipt = ?, updated_at = datetime('now')
           WHERE caller_fingerprint = ? AND request_id = ? AND state = 'pending'`
        )
        .run(
          JSON.stringify({ accepted: { taskId: task.id, dispatchId: id } }),
          accepting.callerFingerprint,
          accepting.requestId
        )
    }
    const creatorIdentity = recordedCreatorIdentity(params.creator)
    // A retry or follow-up by the same creator keeps its connector turn origin so reports still route there.
    const creatorTurnSource =
      creatorIdentity.creatorTurnSource ??
      [params.retryOf, params.followUpOf]
        .map((earlier) => (earlier ? this.getDispatchContextById(earlier) : undefined))
        .find(
          (earlier) =>
            earlier && earlier.creator_turn_source && sameDispatchCreator(earlier, creatorIdentity)
        )?.creator_turn_source ??
      null
    insertStartingDispatchContextRow(this.db, {
      id,
      runId: task.run_id,
      taskId: task.id,
      contractVersion: CURRENT_CONTRACT_VERSION,
      launchTokenHash: params.launchTokenHash ?? null,
      depth: this.resolveChildDispatchDepth(params.creator, params.maxDepth),
      retryOfDispatchId: params.retryOf ?? null,
      priorFailures,
      creatorDispatchId,
      followUpOfDispatchId: params.followUpOf ?? null,
      originRef:
        params.originRef ??
        [params.retryOf, params.followUpOf]
          .map((earlier) => (earlier ? this.getDispatchContextById(earlier)?.origin_ref : null))
          .find((ref) => ref) ??
        null,
      forMessageId:
        params.forMessageId ??
        [params.retryOf, params.followUpOf]
          .map((earlier) => (earlier ? this.getDispatchContextById(earlier)?.for_message_id : null))
          .find((ref) => ref) ??
        null,
      chatLineage:
        params.chatLineage === true ||
        [params.retryOf, params.followUpOf].some(
          (earlier) => earlier && this.getDispatchContextById(earlier)?.chat_lineage === 1
        ),
      ...creatorIdentity,
      creatorTurnSource
    })
    if (params.takesMailOf) {
      takeFollowUpMail(this, params.takesMailOf, id)
    }
    this.db
      .prepare(
        `INSERT INTO worker_dispatches (
           dispatch_id, runtime_epoch, state, stage, start_options
         ) VALUES (?, ?, 'starting', 'accepted', ?)`
      )
      .run(id, params.runtimeEpoch ?? null, JSON.stringify(params.startOptions))
    if (retained) {
      const { authority } = retained
      this.prepareStartingWorkerAuthority({
        dispatchId: id,
        ...authority,
        worktreeId: retained.worktreeId,
        effects: retained.effects,
        setupState: 'not_applicable',
        stage: RETAINED_CHAT_BEFORE_BRIEF_STAGE
      })
      this.transferWorkerTerminalResourceStatement({
        ...authority,
        toDispatchId: id,
        terminalHandle: authority.handle,
        endpointId: params.runtimeEpoch
      })
    }
    if (params.federation) {
      this.db
        .prepare(
          `INSERT INTO federated_dispatches (
             dispatch_id, environment_id, environment_name, peer_fingerprint, protocol_version
           ) VALUES (?, ?, ?, ?, ?)`
        )
        .run(
          id,
          params.federation.environmentId,
          params.federation.environmentName,
          params.federation.peerFingerprint,
          params.federation.protocolVersion
        )
    }
    transitionLifecycleWithDb(this.db, {
      entity: 'task',
      id: task.id,
      from: params.retryOf ? ['failed', 'blocked'] : 'ready',
      to: 'dispatched',
      projection: { result: null, completed_at: null }
    })
    this.db.exec('COMMIT')
    this.hasAnyDispatchContextsCache = true
    const dispatch = this.getDispatchContextById(id) as DispatchContextRow
    this.workerDockSources?.changedDispatch(id)
    return {
      dispatch,
      worker: this.getWorkerDispatch(id) as WorkerDispatchRow,
      task: this.getTask(task.id) as TaskRow
    }
  } catch (error) {
    this.db.exec('ROLLBACK')
    throw error
  }
}

export type WorkerDispatchStartMethods = {
  createStartingWorkerDispatch: typeof createStartingWorkerDispatch
}

export function attachWorkerDispatchStart(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, {
    createStartingWorkerDispatch
  })
}

function sameDispatchCreator(
  earlier: Pick<DispatchContextRow, 'creator_handle' | 'creator_orca_session_id'>,
  creator: { creatorHandle: string | null; creatorOrcaSessionId: string | null }
): boolean {
  if (creator.creatorOrcaSessionId && earlier.creator_orca_session_id) {
    return (
      canonicalOrcaSessionId(creator.creatorOrcaSessionId) ===
      canonicalOrcaSessionId(earlier.creator_orca_session_id)
    )
  }
  return Boolean(creator.creatorHandle && creator.creatorHandle === earlier.creator_handle)
}

/** A Task its paired coordinator reopened gets a new attempt here once its latest attempt settled. */
function reopenSettledAdoptedTask(
  db: OrchestrationDb,
  task: TaskRow,
  runId: string | undefined
): void {
  if (task.run_id !== runId) {
    throw taskNotFoundError(`Task ${task.id} was not found in Run ${runId ?? ''}.`, {
      taskId: task.id
    })
  }
  const latest = db.getDispatchContext(task.id)
  const worker = latest ? db.getWorkerDispatch(latest.id) : undefined
  const settled = worker
    ? ['succeeded', 'failed', 'stopped', 'abandoned'].includes(worker.state)
    : !latest || ['completed', 'failed', 'circuit_broken'].includes(latest.status)
  // A pending Task still waits on its dependencies; the ordinary promotion readies it.
  if (settled && task.status !== 'ready' && task.status !== 'pending') {
    transitionLifecycleWithDb(db.db, {
      entity: 'task',
      id: task.id,
      from: task.status,
      to: 'ready'
    })
  }
}
