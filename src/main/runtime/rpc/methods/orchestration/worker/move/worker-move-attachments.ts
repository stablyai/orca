import { errorMessage } from '#shared/errors/error-message'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import { getRemoteDispatch } from '../../../../../orchestration/db/remote-owned/remote-dispatch-records'
import { settleRemoteAttemptHere } from '../../../../../orchestration/db/remote-owned/remote-placements'
import {
  listWorkerAttachments,
  type RecordedAttachment
} from '../../../../../orchestration/db/worker-dispatch/worker-attachment-store'
import type { TaskMoveGenerationRow } from '../../../../../orchestration/db/session-archive/session-archive-records'
import { revokeGatewayTokensOfDispatch } from '../../../../../orchestration/worker-accounts/worker-account-limit-switch'
import { startAttachedWorker, type AttachedWorkerCaller } from '../start/attached-worker-start'
import { noteWorkerSuperseded } from './worker-superseded-hooks'

type MovedWorker = {
  taskId: string
  /** The Dispatch that moved, and the one that continues its Task on the target. */
  from: string
  to: string
  /** Who started the move; the restarts run as the same caller. */
  caller: string
  generation: number
  /** Stable for this move, so a resent move finds the restarts its first try made. */
  key: string
  /** Resumed from a lost host: what ran there cannot be stopped until it answers again. */
  lost: boolean
}

/**
 * After a worker moved (arch §10): its reviewers restart beside it on a fresh snapshot, its testers
 * stay stopped and are named with the command that restarts them, kept agents go on where they
 * were. One note tells the Run. Never fails the move it follows.
 */
export function reattachAfterMove(
  ctx: AttachedWorkerCaller,
  params: { dispatch: string; from: string },
  move: TaskMoveGenerationRow,
  to: string,
  kind: 'moving' | 'resuming'
): void {
  const moved: MovedWorker = {
    taskId: move.task_id,
    from: params.dispatch,
    to,
    caller: params.from,
    generation: move.generation,
    key: move.request_key ?? move.operation_id ?? `${move.task_id}:${move.generation}`,
    lost: kind === 'resuming'
  }
  void carryAttachments(ctx, moved).catch((error: unknown) =>
    console.warn('[orchestration] re-attaching agents after a move failed', moved.from, error)
  )
}

async function carryAttachments(ctx: AttachedWorkerCaller, moved: MovedWorker): Promise<void> {
  const db = ctx.runtime.parts.orchestration.getOrchestrationDb()
  const lines: string[] = []
  for (const attachment of listWorkerAttachments(db, moved.from)) {
    lines.push(await carryAttachment(ctx, db, moved, attachment))
  }
  if (lines.length > 0) {
    tellRun(ctx, moved, lines)
  }
}

async function carryAttachment(
  ctx: AttachedWorkerCaller,
  db: OrchestrationDb,
  moved: MovedWorker,
  attachment: RecordedAttachment
): Promise<string> {
  const { dispatchId, role } = attachment
  const restart = `orca orchestration worker-start --with ${moved.to} --role ${role} --retry-of ${dispatchId}`
  if (attachment.keep) {
    return `${role} ${dispatchId} was kept and goes on against the old worktree.`
  }
  // Stopped with the worker it was attached to; late reports of it change nothing here, and its
  // relay tokens end now, since a lost host's own stop never reports.
  const remote = getRemoteDispatch(db, dispatchId)
  if (remote) {
    settleRemoteAttemptHere(db, dispatchId, 'abandoned')
    noteWorkerSuperseded(db, { conversationId: remote.conversation_id, dispatchId })
    revokeGatewayTokensOfDispatch(db, remote.conversation_id, dispatchId)
  }
  const stopped = moved.lost
    ? 'is cut off (its host is unreachable; it stops when the host returns)'
    : 'stopped with it'
  if (role !== 'reviewer') {
    return `${role} ${dispatchId} ${stopped}; restart it beside the moved worker with: ${restart}`
  }
  const taskId = taskOf(db, dispatchId)
  try {
    const receipt = await startAttachedWorker(
      {
        from: moved.caller,
        ...(taskId ? { task: taskId, run: db.tasks.getTask(taskId)?.run_id } : {}),
        retryOf: dispatchId,
        with: moved.to,
        role
      },
      ctx,
      `${moved.key}:attach:${dispatchId}`
    )
    return `reviewer ${dispatchId} continues as ${dispatchIdOf(receipt) ?? 'a new Dispatch'} beside it, on a fresh snapshot.`
  } catch (error) {
    const reason = errorMessage(error)
    return `reviewer ${dispatchId} could not restart beside it (${reason}); restart it with: ${restart}`
  }
}

function taskOf(db: OrchestrationDb, dispatchId: string): string | undefined {
  return (
    getRemoteDispatch(db, dispatchId)?.task_id ??
    db.dispatches.getDispatchContextById(dispatchId)?.task_id
  )
}

function dispatchIdOf(receipt: unknown): string | undefined {
  return typeof receipt === 'object' &&
    receipt !== null &&
    'dispatchId' in receipt &&
    typeof receipt.dispatchId === 'string'
    ? receipt.dispatchId
    : undefined
}

function tellRun(ctx: AttachedWorkerCaller, moved: MovedWorker, lines: string[]): void {
  const db = ctx.runtime.parts.orchestration.getOrchestrationDb()
  const task = db.tasks.getTask(moved.taskId)
  const id = `msg_move_attach_${moved.taskId}_${moved.generation}`
  if (!task || db.inbox.getMessageById(id)) {
    return
  }
  const message = db.messages.insertMessage({
    id,
    from: 'orca',
    to: `run:${task.run_id}`,
    subject: `Agents attached to ${moved.from} after its move`,
    body: lines.join('\n'),
    type: 'status',
    priority: 'normal',
    payload: JSON.stringify({ kind: 'worker_attachments_moved', ...moved }),
    runId: task.run_id
  })
  ctx.runtime.parts.mail.notifyMessageArrived(message.to_handle, message.type)
}
