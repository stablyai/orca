import { errorMessage } from '#shared/errors/error-message'
import type { z } from 'zod'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import type { RpcContext } from '../../../../core'
import { ChatMoveParams } from '#shared/rpc-contract/orchestration/orchestration-chat-move-params'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import { generateId } from '../../../../../orchestration/db/generated-id'
import {
  beginTaskMove,
  failTaskMove,
  finishTaskMove,
  setTaskMovePhase
} from '../../../../../orchestration/db/session-archive/session-archive-records'
import type { OrchestrationWorkerServer } from '../../../../../orchestration/federation/environment-transport'
import { callRemoteOwnedServer } from '../../../../../orchestration/federation/remote-owned/remote-owned-calls'
import { NO_ANSWER_CODES } from '../../../../../orchestration/federation/remote-owned/remote-owed-actions'
import { refuseWhenWorkerFleetOff } from '../../../../../orchestration/federation/worker-fleet-switch'
import { isPersonCaller } from '../../access/worker-approval-access'
import { defineOrchestrationMethod } from '../../access/orchestration-method-access'
import {
  ARCHIVE_HERE,
  relayLatestTurn,
  type ArchiveHost
} from '../../worker/move/session-archive-relay'
import { MOVE_TO_HERE, serverHost } from '../../worker/move/worker-move-plan'
import { sealChatForMove, type ChatSealReceipt } from './chat-archive-seal'
import { restoreChatHere, type ChatRestoreReceipt } from './chat-archive-restore'
import { settleChatMoveHere, type ChatSettleReceipt } from './chat-archive-settle'
import { refuseUntrustedHost } from '../../../../../orchestration/hosts/host-start-target'
import { chatMoveRunId } from './chat-move-run'

const SEAL_TIMEOUT_MS = 180_000
const RESTORE_TIMEOUT_MS = 300_000
const SETTLE_TIMEOUT_MS = 30_000
/** Every chat move is a Task of this one Run, so it shows where worker moves show. */
const CHAT_MOVE_RUN_OBJECTIVE = 'Chat moves'

type MoveParams = z.infer<typeof ChatMoveParams>

export type ChatMoveReceipt = {
  moved: true
  taskId: string
  to: string
  /** The chat on the target, and the worktree it was rebuilt in. */
  sessionId: string
  worktreeId: string
  branch: string
  turn: number | null
}

export const ORCHESTRATION_CHAT_MOVE_METHODS = [
  defineOrchestrationMethod({
    name: 'orchestration.chatMove',
    // Runs on this Orca: it dials both the chat's host and the target.
    access: { kind: 'localOnly', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: ChatMoveParams,
    handler: (params, ctx) => {
      // A chat is the person's own conversation: only they move it, never an agent or a paired Orca.
      if (!isPersonCaller(ctx)) {
        throw new OrchestrationError(
          'permission_denied',
          'Only a person moves a chat, from the app or the phone. No effects were applied.',
          { effectsApplied: false }
        )
      }
      return moveChat(params, ctx)
    }
  })
]

/**
 * Moves a Claude or Codex chat (a native chat, or a terminal running one) at a turn boundary:
 * seal it where it runs (stop it, archive its worktree and transcript), copy the turn to the
 * target when they share no archive, rebuild its worktree there and open a chat that resumes the
 * conversation. It rides the worker archive under a carrier Task of the "Chat moves" Run, so the
 * same relay, generation fence and peer checks apply; the Task records each phase and the result.
 */
export async function moveChat(params: MoveParams, ctx: RpcContext): Promise<ChatMoveReceipt> {
  const { runtime } = ctx
  refuseWhenWorkerFleetOff(runtime, 'Moving a chat')
  const source = params.from
    ? await runtime.parts.orchestration.resolveOrchestrationWorkerServer(params.from)
    : null
  const target =
    params.to === MOVE_TO_HERE
      ? null
      : await runtime.parts.orchestration.resolveOrchestrationWorkerServer(params.to)
  if ((source?.environmentId ?? null) === (target?.environmentId ?? null)) {
    throw new OrchestrationError(
      'invalid_argument',
      `The chat already runs on ${params.to}. No effects were applied.`,
      { effectsApplied: false }
    )
  }
  // A chat carries the person's repo and conversation: never to or from a host at trust none.
  for (const host of [source, target]) {
    if (host) {
      refuseUntrustedHost(runtime, host)
    }
  }
  // One move of a chat at a time: a second tap, or the phone and the desktop at once, is refused.
  const key = chatSourceKey(source, params.source)
  if (movesInFlight.has(key)) {
    throw new OrchestrationError(
      'move_in_progress',
      'This chat is already moving. No effects were applied.',
      { effectsApplied: false }
    )
  }
  movesInFlight.add(key)
  try {
    return await runChatMove(params, ctx, source, target)
  } finally {
    movesInFlight.delete(key)
  }
}

const movesInFlight = new Set<string>()

function chatSourceKey(
  source: OrchestrationWorkerServer | null,
  chat: MoveParams['source']
): string {
  const where = source?.environmentId ?? MOVE_TO_HERE
  return chat.kind === 'chat'
    ? `${where}\0chat\0${chat.sessionId}`
    : `${where}\0terminal\0${chat.worktreeId}\0${chat.paneKey}`
}

async function runChatMove(
  params: MoveParams,
  ctx: RpcContext,
  source: OrchestrationWorkerServer | null,
  target: OrchestrationWorkerServer | null
): Promise<ChatMoveReceipt> {
  const { runtime } = ctx
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const taskId = await carrierTask(runtime, params, target)
  const dispatchId = generateId('chatmv')
  const move = beginTaskMove(
    db,
    taskId,
    dispatchId,
    'moving',
    target?.environmentId ?? MOVE_TO_HERE
  )
  if (!move) {
    throw new OrchestrationError('move_in_progress', 'The chat move could not begin.', {
      effectsApplied: false
    })
  }
  const from = source ? serverHost(runtime, taskId, source) : ARCHIVE_HERE
  const settle = (moved: boolean): Promise<ChatSettleReceipt> =>
    onHost<ChatSettleReceipt>(runtime, from, {
      method: 'orchestration.chatArchiveSettle',
      params: { taskId, dispatchId, moved },
      timeoutMs: SETTLE_TIMEOUT_MS,
      here: () => settleChatMoveHere(runtime, dispatchId, moved)
    })
  let sealedThere = false
  let restoreSent = false
  try {
    const to = target ? serverHost(runtime, taskId, target) : ARCHIVE_HERE
    const ref = { taskId, dispatchId }
    const sealParams = {
      source: params.source,
      ...ref,
      generation: move.generation,
      ...(params.force ? { force: true } : {})
    }
    const sealed = await onHost<ChatSealReceipt>(runtime, from, {
      method: 'orchestration.chatArchiveSeal',
      params: sealParams,
      timeoutMs: SEAL_TIMEOUT_MS,
      here: () => sealChatForMove(runtime, sealParams, null)
    })
    sealedThere = true
    setTaskMovePhase(db, taskId, move.generation, 'sealed')
    const relayed = await relayLatestTurn(runtime, ref, from, to)
    setTaskMovePhase(db, taskId, move.generation, 'starting')
    const repo = params.repo ?? relayed.repoSelector
    const restoreParams = {
      ...ref,
      generation: move.generation,
      ...(repo ? { repo } : {}),
      ...(sealed.name ? { name: sealed.name } : {}),
      ...(sealed.options ? { options: sealed.options } : {}),
      ...(params.worktreeName ? { worktreeName: params.worktreeName } : {})
    }
    restoreSent = true
    const restored = await onHost<ChatRestoreReceipt>(runtime, to, {
      method: 'orchestration.chatArchiveRestore',
      params: restoreParams,
      timeoutMs: RESTORE_TIMEOUT_MS,
      here: () => restoreChatHere(restoreParams, ctx)
    })
    finishTaskMove(db, taskId, move.generation, restored.sessionId)
    // The chat now runs on the target; its host may later replace the copy it left behind.
    await settle(true).catch((error: unknown) => {
      console.warn('[chat-move] the source did not record the finished move', error)
    })
    db.taskStatus.updateTaskStatus(
      taskId,
      'completed',
      `Moved to ${target?.name ?? MOVE_TO_HERE}: chat ${restored.sessionId} on branch ${restored.branch}.`
    )
    return {
      moved: true,
      taskId,
      to: params.to,
      sessionId: restored.sessionId,
      worktreeId: restored.worktreeId,
      branch: restored.branch,
      turn: relayed.turn
    }
  } catch (error) {
    // A restore the target never answered may still have opened the chat there.
    const unknownOutcome = restoreSent && target !== null && restoreOutcomeUnknown(error)
    const failure = sealedThere ? withNextStep(error, params, target, unknownOutcome) : error
    const message = errorMessage(failure)
    failTaskMove(db, taskId, move.generation, message, null)
    if (sealedThere && !unknownOutcome) {
      // The target answered, so the chat opened nowhere else: its host shows it again.
      await settle(false).catch((settleError: unknown) => {
        console.warn('[chat-move] the source did not take the failed move back', settleError)
      })
    }
    db.taskStatus.updateTaskStatus(taskId, 'failed', message)
    throw failure
  }
}

/** The target may have opened the chat: it gave no answer, or an unreadable one. */
function restoreOutcomeUnknown(error: unknown): boolean {
  const code = error instanceof Error && 'code' in error ? error.code : undefined
  const data = error instanceof Error && 'data' in error ? error.data : undefined
  if (
    data &&
    typeof data === 'object' &&
    'effectsApplied' in data &&
    data.effectsApplied === false
  ) {
    return false
  }
  return typeof code !== 'string' || code === 'operation_unknown' || NO_ANSWER_CODES.has(code)
}

/** What the person does after a move that sealed the chat and then failed. */
function withNextStep(
  error: unknown,
  params: MoveParams,
  target: OrchestrationWorkerServer | null,
  unknownOutcome: boolean
): unknown {
  const where = target?.name ?? 'this computer'
  const next = unknownOutcome
    ? `${where} did not answer, so the chat may already be open there: check ${where} before reopening it here.`
    : params.source.kind === 'terminal'
      ? 'The terminal was closed for the move; its conversation is intact: resume it in a terminal of the same worktree (claude --resume, or codex resume).'
      : null
  if (!next) {
    return error
  }
  const message = `${errorMessage(error)} ${next}`
  return error instanceof OrchestrationError
    ? new OrchestrationError(error.code, message, error.data)
    : new Error(message)
}

/** A new Task of the "Chat moves" Run for this move; the Run is made once. */
async function carrierTask(
  runtime: OrcaRuntimeService,
  params: MoveParams,
  target: OrchestrationWorkerServer | null
): Promise<string> {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const runId = await chatMoveRunId(
    (id) => db.runs.getRun(id) !== undefined,
    () =>
      db.runs.createRun({
        objective: CHAT_MOVE_RUN_OBJECTIVE,
        coordinatorHandle: null,
        coordinatorPaneKey: null
      }).id
  )
  const what = params.source.kind === 'chat' ? 'chat' : 'terminal chat'
  const to = target?.name ?? 'this computer'
  return db.tasks.createTask({
    runId,
    spec: `Move a ${what} to ${to}.`,
    taskTitle: `Move ${what} to ${to}`
  }).id
}

async function onHost<T>(
  runtime: OrcaRuntimeService,
  host: ArchiveHost,
  call: { method: string; params: unknown; timeoutMs: number; here: () => Promise<T> }
): Promise<T> {
  if (host.kind === 'here') {
    return call.here()
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the answer shape is fixed by the method's own handler in this folder.
  return (await callRemoteOwnedServer(runtime, host.link, {
    method: call.method,
    params: call.params,
    timeoutMs: call.timeoutMs,
    whileLink: ['open']
  })) as T
}
