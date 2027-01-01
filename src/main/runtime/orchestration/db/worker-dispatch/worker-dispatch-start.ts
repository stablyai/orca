import { OrchestrationStore } from '../orchestration-store'
import type { DispatchContextRow, TaskRow, WorkerDispatchRow } from '../orchestration-records'
import { OrchestrationError } from '../../orchestration-error'
import { ensureMutationReceiptCapacity } from '../mutation-receipts/mutation-receipt-capacity'
import { ORCHESTRATION_CONTRACT_VERSION as CURRENT_CONTRACT_VERSION } from '#shared/orchestration/orchestration-runtime-capabilities'
import { generateId } from '../generated-id'
import type { OrchestrationDb } from '../orchestration-db'
import { insertStartingDispatchContextRow } from '../dispatch-row-writer'
import { inheritConnectorTurnSource, recordedCreatorIdentity } from '../dispatch-depth'
import { getProvenRemoteDispatchCreator } from '../remote-owned/remote-placement-hold'
import { transitionLifecycleWithDb } from '../lifecycle-transition'
import { taskNotFoundError } from '../../coordinator/dispatch/task-dispatch-refusal'
import { claimTaskForStart } from '../tasks/task-start-claim'
import {
  assertWorkerFollowUpUnclaimed,
  takeFollowUpMail
} from '../dispatch-context/worker-follow-up-lineage'
import { FOLLOW_UP_MESSAGE_TYPES } from '../dispatch-context/worker-follow-up-plan'
import { assertAnswerContinuesWorker } from '../dispatch-context/answered-worker-continuation'
import { requireRetainedWorkerTerminal } from '../worker-terminal/worker-terminal-transfer'
import { recordHandoffWorker } from '../../dock/worker-dock-delegations'
import { isQuestionLinkInferred } from '../questions/inferred-question-link'
import type { StartingWorkerDispatchParams } from './starting-worker-dispatch-params'
import { RETAINED_CHAT_BEFORE_BRIEF_STAGE } from './restart-cut-worker-start'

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
  const latest = db.dispatches.getDispatchContext(task.id)
  const worker = latest ? db.workerDispatches.getWorkerDispatch(latest.id) : undefined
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

function inheritedFollowUpKind(
  orchestration: OrchestrationDb,
  followUpEarlier: DispatchContextRow | undefined
): StartingWorkerDispatchParams['taskKind'] {
  if (!followUpEarlier) {
    return undefined
  }
  const kind = orchestration.tasks.getTask(followUpEarlier.task_id)?.kind
  return kind === 'worker' || kind === 'reviewer' ? kind : undefined
}

function resolveStartingTaskKind(
  orchestration: OrchestrationDb,
  params: StartingWorkerDispatchParams,
  followUpEarlier: DispatchContextRow | undefined
): StartingWorkerDispatchParams['taskKind'] {
  return params.taskKind ?? inheritedFollowUpKind(orchestration, followUpEarlier)
}

function syncStartingTaskKind(
  orchestration: OrchestrationDb,
  task: TaskRow,
  kind: StartingWorkerDispatchParams['taskKind']
): StartingWorkerDispatchParams['taskKind'] {
  const current = task.kind === 'worker' || task.kind === 'reviewer' ? task.kind : undefined
  if (!kind || kind === current) {
    return current
  }
  orchestration.tasks.setTaskKind(task.id, kind)
  return kind
}

export class WorkerStartStore extends OrchestrationStore {
  createStartingWorkerDispatch(params: StartingWorkerDispatchParams): {
    dispatch: DispatchContextRow
    worker: WorkerDispatchRow
    task: TaskRow
  } {
    return this.notifyCrewAfter('createStartingWorkerDispatch', params, () => {
      this.db.exec('BEGIN IMMEDIATE')
      try {
        if (params.followUpOf) {
          assertWorkerFollowUpUnclaimed(this.orchestration, params.followUpOf)
          if (params.answersDispatch) {
            assertAnswerContinuesWorker(
              this.orchestration,
              params.followUpOf,
              params.answersDispatch
            )
          }
          const mailbox = params.takesMailOf && `dispatch:${params.takesMailOf}`
          if (
            mailbox &&
            this.orchestration.inbox.getUnreadMessages(mailbox, [...FOLLOW_UP_MESSAGE_TYPES])
              .length === 0
          ) {
            // The worker read it while its follow-up was placed, as with `ask --resume`.
            const why = `${mailbox} has no unread mail left.`
            throw new OrchestrationError('dispatch_inactive', why, { effectsApplied: false })
          }
        }
        const retained = params.retainedChat
        if (retained) {
          requireRetainedWorkerTerminal(this.orchestration, retained.authority, retained.worktreeId)
        }
        if (params.mutationReceipt) {
          const { callerFingerprint, requestId, method, payloadHash } = params.mutationReceipt
          const existing = this.orchestration.mutationReceipts.getMutationReceipt(
            callerFingerprint,
            requestId
          )
          if (existing) {
            if (existing.method !== method || existing.payload_hash !== payloadHash) {
              throw new OrchestrationError(
                'request_mismatch',
                `Mutation request ${requestId} was already used with different input.`
              )
            }
            throw new OrchestrationError(
              'operation_unknown',
              `Mutation ${requestId} already has a durable acceptance record.`
            )
          }
          ensureMutationReceiptCapacity(this.db)
          this.db
            .prepare(
              `INSERT INTO mutation_receipts (
             caller_fingerprint, request_id, method, payload_hash, state
           ) VALUES (?, ?, ?, ?, 'pending')`
            )
            .run(callerFingerprint, requestId, method, payloadHash)
        }
        const adopted = params.adoptTaskId
          ? this.orchestration.tasks.getTask(params.adoptTaskId)
          : undefined
        if (adopted && !params.retryOf) {
          reopenSettledAdoptedTask(this.orchestration, adopted, params.taskRunId)
        }
        const retryEarlier = params.retryOf
          ? this.orchestration.dispatches.getDispatchContextById(params.retryOf)
          : undefined
        const followUpEarlier = params.followUpOf
          ? this.orchestration.dispatches.getDispatchContextById(params.followUpOf)
          : undefined
        const taskKind = resolveStartingTaskKind(this.orchestration, params, followUpEarlier)
        const existingTaskId = params.taskId || adopted?.id
        const task = existingTaskId
          ? this.orchestration.tasks.getTask(existingTaskId)
          : params.taskSpec
            ? this.orchestration.tasks.createTask({
                id: params.adoptTaskId,
                spec: params.taskSpec,
                taskTitle: params.taskTitle,
                displayName: params.taskDisplayName,
                kind: taskKind,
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
        const acceptedTaskKind = syncStartingTaskKind(this.orchestration, task, params.taskKind)
        const peerRun = this.orchestration.peerRuns.getPeerRun(task.run_id)
        if (peerRun?.state === 'closed') {
          // Starts, follow-ups and helpers alike: its coordinator cancelled it.
          throw new OrchestrationError(
            'run_not_found',
            `Run ${task.run_id} was cancelled by ${peerRun.home_label}. No effects were applied.`,
            { effectsApplied: false }
          )
        }
        const { priorFailures } = claimTaskForStart(this.orchestration, task, {
          retryOf: params.retryOf
        })

        const id = generateId('ctx')
        const creatorDispatchId = this.orchestration.dispatchDepth.resolveCreatorDispatchId(
          params.creator
        )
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
        if (
          creatorDispatchId &&
          this.orchestration.workerStops.isWorkerStopRequested(creatorDispatchId)
        ) {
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
              JSON.stringify({
                accepted: {
                  taskId: task.id,
                  dispatchId: id,
                  ...(acceptedTaskKind ? { kind: acceptedTaskKind } : {})
                }
              }),
              accepting.callerFingerprint,
              accepting.requestId
            )
        }
        const earlierDispatches = [retryEarlier, followUpEarlier].filter(
          (row): row is DispatchContextRow => Boolean(row)
        )
        const earlierLink = earlierDispatches.find((row) => row.for_message_id)
        const questionInferred = params.forMessageId
          ? params.questionInferred === true
          : earlierLink !== undefined && isQuestionLinkInferred(this.orchestration, earlierLink.id)
        const retryRemoteEarlier =
          params.retryOf && !retryEarlier
            ? getProvenRemoteDispatchCreator(this.orchestration, params.retryOf, task.run_id)
            : undefined
        const creator = inheritConnectorTurnSource(recordedCreatorIdentity(params.creator), [
          ...earlierDispatches.filter((row) => row.run_id === task.run_id),
          retryRemoteEarlier
        ])
        const handoffMessageId =
          params.handoffMessageId ?? earlierDispatches[0]?.handoff_message_id ?? null
        insertStartingDispatchContextRow(this.db, {
          id,
          runId: task.run_id,
          taskId: task.id,
          contractVersion: CURRENT_CONTRACT_VERSION,
          launchTokenHash: params.launchTokenHash ?? null,
          depth: this.orchestration.dispatchDepth.resolveChildDispatchDepth(
            params.creator,
            params.maxDepth
          ),
          retryOfDispatchId: params.retryOf ?? null,
          priorFailures,
          creatorDispatchId,
          followUpOfDispatchId: params.followUpOf ?? null,
          originRef:
            params.originRef ?? earlierDispatches.find((row) => row.origin_ref)?.origin_ref ?? null,
          forMessageId: params.forMessageId ?? earlierLink?.for_message_id ?? null,
          chatLineage:
            params.chatLineage === true || earlierDispatches.some((row) => row.chat_lineage === 1),
          handoffMessageId,
          ...creator
        })
        recordHandoffWorker(this.orchestration, handoffMessageId, creator.creatorOrcaSessionId)
        if (params.takesMailOf) {
          takeFollowUpMail(this.orchestration, params.takesMailOf, id)
        }
        this.db
          .prepare(
            `INSERT INTO worker_dispatches (
           dispatch_id, runtime_epoch, state, stage, start_options
         ) VALUES (?, ?, 'starting', 'accepted', ?)`
          )
          .run(
            id,
            params.runtimeEpoch ?? null,
            JSON.stringify(
              questionInferred
                ? { ...Object(params.startOptions), questionInferred }
                : params.startOptions
            )
          )
        if (retained) {
          const { authority } = retained
          this.orchestration.workerAuthority.prepareStartingWorkerAuthority({
            dispatchId: id,
            ...authority,
            worktreeId: retained.worktreeId,
            effects: retained.effects,
            setupState: 'not_applicable',
            stage: RETAINED_CHAT_BEFORE_BRIEF_STAGE
          })
          this.orchestration.workerTerminals.transferWorkerTerminalResourceStatement({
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
          from: params.retryOf ? ['failed', 'blocked', 'ready'] : 'ready',
          to: 'dispatched',
          projection: { result: null, completed_at: null }
        })
        this.db.exec('COMMIT')
        this.orchestration.hasAnyDispatchContextsCache = true
        const dispatch = this.orchestration.dispatches.getDispatchContextById(id)!
        this.orchestration.workerDockSources?.changedDispatch(id)
        return {
          dispatch,
          worker: this.orchestration.workerDispatches.getWorkerDispatch(id)!,
          task: this.orchestration.tasks.getTask(task.id)!
        }
      } catch (error) {
        this.db.exec('ROLLBACK')
        throw error
      }
    })
  }
}
