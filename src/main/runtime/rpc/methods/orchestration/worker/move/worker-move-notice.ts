import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import type { AgentMailPart } from '../../../../../orchestration/mailbox/agent-mail-part'
import { noteWorkerMoved } from './worker-superseded-hooks'
import type { RelayedTurn } from './session-archive-relay'

/** News for the Task's Run: its worker now runs elsewhere. Status mail, never an escalation. */
export function noticeWorkerMoved(
  runtime: {
    parts: {
      orchestration: Pick<OrcaRuntimeService['parts']['orchestration'], 'getOrchestrationDb'>
    }
  } & {
    parts: { mail: Pick<AgentMailPart, 'notifyMessageArrived'> }
  },
  move: {
    taskId: string
    from: string
    to: string
    target: string
    /** Where it ran before. */
    source: string
    /** The hosts on either side; null is this coordinator. */
    fromEnvironmentId: string | null
    toEnvironmentId: string | null
    kind: 'moving' | 'resuming'
    generation: number
    /** The archived turn it continues from; null when none was archived and it started over. */
    turn: number | null
  }
): void {
  try {
    const db = runtime.parts.orchestration.getOrchestrationDb()
    const task = db.tasks.getTask(move.taskId)
    if (!task) {
      return
    }
    const id = `msg_move_${move.taskId}_${move.generation}`
    if (db.inbox.getMessageById(id)) {
      return
    }
    const { fromEnvironmentId, toEnvironmentId, ...mail } = move
    const what =
      move.turn === null
        ? `It moved from ${move.source} to ${move.target} after ${move.source} stopped responding; no turn of it was archived, so Orca started the Task over there`
        : move.kind === 'resuming'
          ? `It moved from ${move.source} to ${move.target} after ${move.source} stopped responding; Orca resumed it from archived turn ${move.turn}, the newest it could reach (anything after it stayed on ${move.source}, including mail you sent it after that turn: send that again)`
          : `It moved from ${move.source} to ${move.target} at a turn boundary, from archived turn ${move.turn}`
    const message = db.messages.insertMessage({
      id,
      from: 'orca',
      to: `run:${task.run_id}`,
      subject: `Worker for ${move.taskId} continues as Dispatch ${move.to}`,
      body: `${what}. Dispatch ${move.from} ended; Dispatch ${move.to} continues the same Task, branch and conversation. Address it from now on.`,
      type: 'status',
      priority: 'normal',
      payload: JSON.stringify({ ...mail, kind: 'worker_moved', how: move.kind }),
      runId: task.run_id
    })
    runtime.parts.mail.notifyMessageArrived(message.to_handle, message.type)
    // Once per move generation, like the mail.
    noteWorkerMoved(db, {
      taskId: move.taskId,
      fromDispatchId: move.from,
      toDispatchId: move.to,
      fromEnvironmentId,
      fromName: move.source,
      toEnvironmentId,
      toName: toEnvironmentId === null ? null : move.target,
      kind: move.kind,
      turn: move.turn
    })
  } catch (error) {
    console.warn('[orchestration] could not tell the Run its worker moved', move, error)
  }
}

/** The Run is told once auto-resume stopped trying: the worker stays lost until someone acts. */
export function noticeResumeGaveUp(
  runtime: {
    parts: {
      orchestration: Pick<OrcaRuntimeService['parts']['orchestration'], 'getOrchestrationDb'>
    }
  } & {
    parts: { mail: Pick<AgentMailPart, 'notifyMessageArrived'> }
  },
  lost: { taskId: string; dispatchId: string; environmentId: string },
  reason: string | undefined
): void {
  try {
    const db = runtime.parts.orchestration.getOrchestrationDb()
    const task = db.tasks.getTask(lost.taskId)
    const id = `msg_resume_gave_up_${lost.dispatchId}`
    if (!task || db.inbox.getMessageById(id)) {
      return
    }
    const message = db.messages.insertMessage({
      id,
      from: 'orca',
      to: `run:${task.run_id}`,
      subject: `Worker for ${lost.taskId} was lost and not resumed`,
      body: `Dispatch ${lost.dispatchId} was lost with its server and Orca found no place to resume it${reason ? `: ${reason}` : ''}. Resume it with orca orchestration worker-move --dispatch ${lost.dispatchId} --to <server> --lost, or retry the Task.`,
      type: 'status',
      priority: 'normal',
      payload: JSON.stringify({ kind: 'worker_resume_gave_up', ...lost, reason: reason ?? null }),
      runId: task.run_id
    })
    runtime.parts.mail.notifyMessageArrived(message.to_handle, message.type)
  } catch (error) {
    console.warn('[orchestration] could not tell the Run a lost worker stays lost', lost, error)
  }
}

/** A host fell silent with this worker: it may still run there, so only the owner can call it gone. */
export function noticeAwayNotReplaced(
  runtime: {
    parts: {
      orchestration: Pick<OrcaRuntimeService['parts']['orchestration'], 'getOrchestrationDb'>
    }
  } & {
    parts: { mail: Pick<AgentMailPart, 'notifyMessageArrived'> }
  },
  away: { taskId: string; dispatchId: string; environmentId: string; episode: string }
): void {
  try {
    const db = runtime.parts.orchestration.getOrchestrationDb()
    const task = db.tasks.getTask(away.taskId)
    // Once per silence: a later one of the same host is told again.
    const id = `msg_away_not_replaced_${away.dispatchId}_${away.episode}`
    if (!task || db.inbox.getMessageById(id)) {
      return
    }
    const message = db.messages.insertMessage({
      id,
      from: 'orca',
      to: `run:${task.run_id}`,
      subject: `Worker for ${away.taskId} is on a host that stopped answering`,
      body: `Dispatch ${away.dispatchId} runs on a host that went away without proof it stopped, so Orca does not start a second copy. If that host is down, run orca orchestration server-lost --server ${away.environmentId} and Orca resumes the worker elsewhere (that marks every worker of this Orca on that host lost, of any Run); if it comes back, the worker continues there.`,
      type: 'status',
      priority: 'normal',
      payload: JSON.stringify({ kind: 'worker_away_not_replaced', ...away }),
      runId: task.run_id
    })
    runtime.parts.mail.notifyMessageArrived(message.to_handle, message.type)
  } catch (error) {
    console.warn('[orchestration] could not tell the Run its worker host went away', away, error)
  }
}

/** What a person reads stayed on the source; only the resumed agent was told before. */
export function leftOnSource(
  source: string,
  relayed: Pick<RelayedTurn, 'leftBehind' | 'uncarried'> | null
): { source: string; leftBehind: string[]; uncarried: string[] } {
  return { source, leftBehind: relayed?.leftBehind ?? [], uncarried: relayed?.uncarried ?? [] }
}
