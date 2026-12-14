import type { z } from 'zod'
import type { RpcContext } from '../../../../core'
import { WorkerStartParams } from '../../../../../../../shared/rpc-contract/orchestration/orchestration-worker-start-params'
import {
  WorkerMoveParams,
  WorkerMoveTargetsParams
} from '../../../../../../../shared/rpc-contract/orchestration/orchestration-worker-move-params'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import type { OrchestrationWorkerServer } from '../../../../../orchestration/federation/environment-transport'
import { settleRemoteAttemptHere } from '../../../../../orchestration/db/remote-owned/remote-placements'
import {
  failTaskMove,
  finishTaskMove,
  setTaskMovePhase,
  type TaskMoveGenerationRow
} from '../../../../../orchestration/db/session-archive/session-archive-records'
import { startRemoteOwnedWorker } from '../../../../../orchestration/federation/remote-owned/remote-owned-start'
import { defineOrchestrationMethod } from '../../access/orchestration-method-access'
import { startWorker } from '../worker-start-method'
import {
  describeSource,
  trackMoveInFlight,
  serverHost,
  sourceHost,
  sourceName,
  startRepoOf,
  MOVE_TO_HERE,
  takeMove,
  type MoveSource
} from './worker-move-plan'
import { sealSource } from './worker-move-seal-source'
import { confirmMoveBasis } from './worker-move-basis'
import { claimLease, federationLeases, releaseFailedMoveLease } from './worker-move-leases'
import { ARCHIVE_HERE, relayTurnForMove, type RelayedTurn } from './session-archive-relay'
import { noticeWorkerMoved } from './worker-move-notice'
import { reattachAfterMove } from './worker-move-attachments'
import { requireLostSource } from './worker-move-lost-source'
import { requireOwnMove, takeOverStuckReplacement } from './worker-move-stuck-resume'
import { requireMoveTarget, requireTargetProject } from './worker-move-target-check'
import { withMoveTargetRoom } from './worker-move-target-room'
import { requireMoveCallerCoordinates } from './worker-move-caller'
import { noteWorkerPlacedByMove, noteWorkerSuperseded } from './worker-superseded-hooks'
import {
  isWorkerFleetOn,
  refuseWhenWorkerFleetOff
} from '../../../../../orchestration/federation/worker-fleet-switch'
import { moveCallerContext, ownerMoveCaller } from './worker-move-coordinator'

type MoveParams = z.infer<typeof WorkerMoveParams> & { from: string }
export type WorkerMoveCaller = Pick<
  RpcContext,
  'runtime' | 'orchestrationMutation' | 'orchestrationCompatibilityEvidence' | 'orchestrationCaller'
> &
  Partial<Pick<RpcContext, 'caller' | 'clientKind' | 'clientCapabilities'>>

export const ORCHESTRATION_WORKER_MOVE_METHODS = [
  defineOrchestrationMethod({
    name: 'orchestration.workerMove',
    // Runs on the coordinator: it seals the worker where it runs and starts it elsewhere.
    access: { kind: 'localOnly', caller: 'from', targets: { dispatch: 'dispatch' } },
    permission: 'workspace',
    share: 'not-shared',
    params: WorkerMoveParams,
    handler: async (declared, ctx) => {
      const params = { ...declared, from: declared.from ?? ownerMoveCaller(ctx, declared.dispatch) }
      if (params.lost) {
        await requireLostSource(ctx, params.dispatch)
        await takeOverStuckReplacement(ctx.runtime, params)
        return moveWorker(params, ctx, 'resuming')
      }
      // A worker in a turn is queued for the turn's end (Fleet on), unless --force cuts the turn.
      const { moveOrQueue, startQueuedMoveRunner } =
        await import('../../../../../orchestration/fleet-dashboard/queued-moves/queued-move-queue')
      return moveOrQueue(ctx.runtime, params, {
        run: () => moveWorker(params, ctx, 'moving'),
        // A person, checked by ownerMoveCaller.
        authorize: () =>
          declared.from === undefined
            ? undefined
            : requireMoveCallerCoordinates(ctx, params.dispatch, declared.from),
        startRunner: () => startQueuedMoveRunner(ctx.runtime)
      })
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.workerMoveTargets',
    access: { kind: 'localOnly', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    params: WorkerMoveTargetsParams,
    handler: async (params, { runtime }) => {
      const { listWorkerMoveTargets, listWorkerStartPools, listOwnStartTarget } =
        await import('./worker-move-target-list')
      // A new worker still starts here with the fleet off: this computer and its agents only.
      if (params.forStart && !isWorkerFleetOn(runtime)) {
        return { targets: [await listOwnStartTarget(runtime)], pools: [], fleet: false }
      }
      refuseWhenWorkerFleetOff(runtime, 'Moving a worker')
      // Pools ride along for the dock's "New worker in pool": the same answer, one call.
      return {
        targets: await listWorkerMoveTargets(runtime, { agentsHere: params.forStart === true }),
        pools: listWorkerStartPools(runtime),
        fleet: true
      }
    }
  })
]

/**
 * Moves a worker at a turn boundary, or resumes a lost one (`resuming`): seal it where it runs
 * (stop, archive its last turn, fence), copy the turn to the target when they share no archive,
 * then start a retry of its Task there that restores the turn and resumes the conversation. Each
 * phase is recorded, so a failed move sent again continues where it stopped; the Task's move
 * generation and the lease's operation id keep two moves, or a move and a resume, apart.
 */
export async function moveWorker(
  params: MoveParams,
  ctx: WorkerMoveCaller,
  kind: 'moving' | 'resuming'
): Promise<unknown> {
  const { runtime } = ctx
  // Every move goes through here: the RPC, an automatic resume and a host drain.
  refuseWhenWorkerFleetOff(
    runtime,
    kind === 'resuming' ? 'Resuming a lost worker' : 'Moving a worker'
  )
  const source = describeSource(runtime, params.dispatch)
  const acting = await moveCallerContext(ctx, params.from)
  const target =
    params.to === MOVE_TO_HERE ? null : await runtime.resolveOrchestrationWorkerServer(params.to)
  const targetKey = target?.environmentId ?? MOVE_TO_HERE
  if ((target?.environmentId ?? null) === source.environmentId) {
    throw new OrchestrationError(
      'invalid_argument',
      `Dispatch ${params.dispatch} already runs on ${params.to}. No effects were applied.`,
      { effectsApplied: false }
    )
  }
  await requireMoveTarget(runtime, params, source, target, kind === 'moving')
  return withMoveTargetRoom(runtime, target, kind === 'moving', async () => {
    const move = takeMove(runtime, source, params.dispatch, kind, targetKey)
    const done = trackMoveInFlight(source.taskId)
    try {
      return await runMove(acting, params, kind, { source, target, move })
    } finally {
      done()
    }
  })
}

async function runMove(
  ctx: WorkerMoveCaller,
  params: MoveParams,
  kind: 'moving' | 'resuming',
  plan: {
    source: MoveSource
    target: OrchestrationWorkerServer | null
    move: TaskMoveGenerationRow
  }
): Promise<unknown> {
  const { runtime } = ctx
  const db = runtime.getOrchestrationDb()
  const { source, target, move } = plan
  const leases = federationLeases(runtime)
  const operationId = move.operation_id ?? ''
  const at = () => new Date().toISOString()
  if (!claimLease(leases, params.dispatch, { kind: 'moving', operationId, at: at() })) {
    failTaskMove(
      db,
      source.taskId,
      move.generation,
      'The lease was settled by another request.',
      null
    )
    throw new OrchestrationError(
      'move_in_progress',
      `Dispatch ${params.dispatch} was already resolved by another request. No effects were applied.`,
      { effectsApplied: false }
    )
  }
  let unsealed = move.phase === 'sealing'
  let starting = false
  try {
    if (unsealed) {
      const basis = await confirmMoveBasis(runtime, {
        dispatchId: params.dispatch,
        source,
        target,
        repo: params.repo
      })
      await sealSource(
        runtime,
        source,
        params.dispatch,
        move.generation,
        params.force === true,
        basis
      )
      setTaskMovePhase(db, source.taskId, move.generation, 'sealed')
      unsealed = false
    }
    if (source.environmentId !== null) {
      // Late reports from the sealed attempt change nothing here; the Task can be retried.
      settleRemoteAttemptHere(db, params.dispatch, 'abandoned')
    }
    if (source.conversationId) {
      // What the old attempt was given ends before the new one starts (its push branch frees up).
      noteWorkerSuperseded(db, {
        conversationId: source.conversationId,
        dispatchId: params.dispatch
      })
    }
    const ref = { taskId: source.taskId, dispatchId: params.dispatch }
    const to = target ? serverHost(runtime, source.taskId, target) : ARCHIVE_HERE
    // A lost host cannot serve its archive: the target's or this Orca's shared copy stands in.
    const from = kind === 'resuming' ? null : sourceHost(runtime, source)
    const relayed = await relayTurnForMove(runtime, ref, from, to)
    // Else the project its start named there; with none the target would use the caller's workspace.
    const repo = params.repo ?? relayed?.repoSelector ?? startRepoOf(runtime, source) ?? undefined
    if (kind === 'resuming') {
      // Checked before the start is pinned to this target, so the next candidate can take it.
      await requireTargetProject(runtime, { ...params, repo }, source, target)
    }
    // A move rolled back while it hung sends no start, and announces none it sent.
    requireOwnMove(setTaskMovePhase(db, source.taskId, move.generation, 'starting'), params)
    starting = true
    const receipt = await startOnTarget(ctx, { ...params, repo }, move, target?.name, relayed)
    const moved = dispatchIdOf(receipt)
    requireOwnMove(finishTaskMove(db, source.taskId, move.generation, moved), params)
    if (to.kind === 'server') {
      noteWorkerPlacedByMove(db, {
        conversationId: to.link.conversation_id,
        dispatchId: moved,
        branch: restoredBranchOf(receipt)
      })
    }
    claimLease(
      leases,
      params.dispatch,
      { kind: 'replaced', replacementDispatchId: moved, at: at() },
      operationId
    )
    noticeWorkerMoved(runtime, {
      taskId: source.taskId,
      from: params.dispatch,
      to: moved,
      target: target?.name ?? MOVE_TO_HERE,
      source: sourceName(runtime, source),
      fromEnvironmentId: source.environmentId,
      toEnvironmentId: target?.environmentId ?? null,
      kind,
      generation: move.generation,
      turn: relayed?.turn ?? null
    })
    reattachAfterMove(ctx, params, move, moved, kind)
    return { moved: true, from: params.dispatch, dispatchId: moved, to: params.to, receipt }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    failTaskMove(db, source.taskId, move.generation, message, null)
    releaseFailedMoveLease(leases, params.dispatch, operationId, at(), error, {
      kind,
      unsealed,
      starting
    })
    throw error
  }
}

async function startOnTarget(
  ctx: WorkerMoveCaller,
  params: MoveParams,
  move: TaskMoveGenerationRow,
  targetName: string | undefined,
  /** Null: nothing was archived, so the retry starts over from the Task. */
  archived: RelayedTurn | null
): Promise<unknown> {
  const start = WorkerStartParams.parse({
    from: params.from,
    // The Task's own Run, so a resume nobody typed still binds where the Task lives.
    run: ctx.runtime.getOrchestrationDb().getTask(move.task_id)?.run_id,
    task: move.task_id,
    retryOf: params.dispatch,
    // The target makes the worktree from the archive; new-top-level is what a server accepts first.
    worktree: 'new-top-level',
    // A resume nobody typed names no project: the one the worker was started in.
    ...(params.repo ? { repo: params.repo } : {}),
    ...(targetName ? { on: targetName } : {}),
    // Without an archived turn the retry starts over from the Task.
    ...(archived
      ? {
          resumeFrom: {
            taskId: move.task_id,
            dispatchId: params.dispatch,
            generation: move.generation
          }
        }
      : {})
  })
  // The recorded key makes a start sent again after an uncertain answer find the first one.
  if (targetName) {
    return startRemoteOwnedWorker(ctx.runtime, start, ctx, move.request_key ?? undefined)
  }
  // A start here sent before an earlier try of this move failed is its result, not a second one.
  const earlier = ctx.runtime.getOrchestrationDb().getDispatchContext(move.task_id)
  // Only while this move is past its seal and the retry it made is still live.
  return move.phase === 'starting' &&
    earlier?.retry_of_dispatch_id === params.dispatch &&
    (earlier.status === 'pending' || earlier.status === 'dispatched')
    ? { dispatchId: earlier.id, reconciled: true }
    : startWorker(start, ctx)
}

function restoredBranchOf(receipt: unknown): string | null {
  const branch =
    receipt && typeof receipt === 'object' && 'restoredBranch' in receipt
      ? receipt.restoredBranch
      : null
  return typeof branch === 'string' ? branch : null
}

function dispatchIdOf(receipt: unknown): string {
  const id =
    receipt && typeof receipt === 'object' && 'dispatchId' in receipt
      ? receipt.dispatchId
      : undefined
  if (typeof id !== 'string' || id === '') {
    throw new OrchestrationError(
      'operation_unknown',
      'The target answered without naming the worker it started; send the move again to reconcile it.'
    )
  }
  return id
}
