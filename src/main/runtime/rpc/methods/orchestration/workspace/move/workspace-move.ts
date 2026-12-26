import type { z } from 'zod'
import type { RpcContext } from '../../../../core'
import { WorkspaceMoveParams } from '../../../../../../../shared/rpc-contract/orchestration/orchestration-workspace-move-params'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import { generateId } from '../../../../../orchestration/db/generated-id'
import {
  beginTaskMove,
  failTaskMove,
  finishTaskMove,
  setTaskMovePhase
} from '../../../../../orchestration/db/session-archive/session-archive-records'
import type { OrchestrationWorkerServer } from '../../../../../orchestration/federation/environment-transport'
import { refuseWhenWorkerFleetOff } from '../../../../../orchestration/federation/worker-fleet-switch'
import { refuseUntrustedHost } from '../../../../../orchestration/hosts/host-start-target'
import { isPersonCaller } from '../../access/worker-approval-access'
import { defineOrchestrationMethod } from '../../access/orchestration-method-access'
import { ARCHIVE_HERE, relayLatestTurn } from '../../worker/move/session-archive-relay'
import { MOVE_TO_HERE, serverHost } from '../../worker/move/worker-move-plan'
import { describeWorkspaceHere, type WorkspaceMoveDescription } from './workspace-move-source'
import { messageOf, onHost, optional } from './workspace-move-calls'
import { precheckTarget } from './workspace-move-precheck'
import { chatsLeftWarning, moveChatsInto, type WorkspaceChatsMoved } from './workspace-move-chats'
import { carrierTask, restoreOutcomeUnknown } from './workspace-move-task'
import {
  sealWorkspaceForMove,
  settleWorkspaceMoveHere,
  type WorkspaceSealReceipt,
  type WorkspaceSettleReceipt
} from './workspace-archive-seal'
import { restoreWorkspaceHere, type WorkspaceRestoreReceipt } from './workspace-archive-restore'

const DESCRIBE_TIMEOUT_MS = 30_000
const SEAL_TIMEOUT_MS = 300_000
const RESTORE_TIMEOUT_MS = 600_000
const SETTLE_TIMEOUT_MS = 120_000
const NO_EFFECTS = { effectsApplied: false } as const

type MoveParams = z.infer<typeof WorkspaceMoveParams>

export type WorkspaceMoveReceipt = {
  moved: boolean
  /** True for a dry run: the target was checked and nothing moved. */
  checked: boolean
  taskId: string | null
  to: string
  kind: 'worktree' | 'folder'
  /** The workspace on the target; null for a dry run. */
  worktreeId: string | null
  path: string | null
  branch: string | null
  chats: WorkspaceChatsMoved
  terminals: number
  /** The workspace was removed from its source once the target opened it. */
  sourceRemoved: boolean
  warnings: string[]
}

export const ORCHESTRATION_WORKSPACE_MOVE_METHODS = [
  defineOrchestrationMethod({
    name: 'orchestration.workspaceMove',
    // Runs on this Orca: it dials both the workspace's host and the target.
    access: { kind: 'localOnly', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: WorkspaceMoveParams,
    handler: (params, ctx) => {
      // A person moves a workspace: from the app, the phone, or the orca CLI on this computer; a
      // paired Orca's forwarded call never does.
      const localCli = ctx.caller?.kind === 'local-cli' && ctx.orchestrationCaller?.kind !== 'peer'
      if (!isPersonCaller(ctx) && !localCli) {
        throw new OrchestrationError(
          'permission_denied',
          'Only a person moves a workspace, from the app, the phone or the orca CLI. No effects were applied.',
          NO_EFFECTS
        )
      }
      return moveWorkspace(params, ctx)
    }
  })
]

const movesInFlight = new Set<string>()

/**
 * Moves a workspace to another computer: check the target can take it, seal it where it is (its
 * terminals close, its files are archived), rebuild it on the target, move each of its chats into
 * the rebuilt worktree, and open as many terminals there. The source is removed only once the
 * target opened the workspace and every chat followed; until then it stays as it was.
 */
export async function moveWorkspace(
  params: MoveParams,
  ctx: RpcContext
): Promise<WorkspaceMoveReceipt> {
  const { runtime } = ctx
  refuseWhenWorkerFleetOff(runtime, 'Moving a workspace')
  const source = params.from ? await runtime.resolveOrchestrationWorkerServer(params.from) : null
  const target =
    params.to === MOVE_TO_HERE ? null : await runtime.resolveOrchestrationWorkerServer(params.to)
  if ((source?.environmentId ?? null) === (target?.environmentId ?? null)) {
    throw new OrchestrationError(
      'invalid_argument',
      `The workspace is already on ${params.to}. No effects were applied.`,
      NO_EFFECTS
    )
  }
  for (const host of [source, target]) {
    if (host) {
      refuseUntrustedHost(runtime, host)
    }
  }
  const key = `${source?.environmentId ?? MOVE_TO_HERE}\0${params.worktree}`
  if (movesInFlight.has(key)) {
    throw new OrchestrationError(
      'move_in_progress',
      'This workspace is already moving. No effects were applied.',
      NO_EFFECTS
    )
  }
  movesInFlight.add(key)
  try {
    return await runWorkspaceMove(params, ctx, source, target)
  } finally {
    movesInFlight.delete(key)
  }
}

async function runWorkspaceMove(
  params: MoveParams,
  ctx: RpcContext,
  source: OrchestrationWorkerServer | null,
  target: OrchestrationWorkerServer | null
): Promise<WorkspaceMoveReceipt> {
  const { runtime } = ctx
  const db = runtime.getOrchestrationDb()
  const targetName = target?.name ?? 'this computer'
  const taskId = await carrierTask(runtime, params, targetName)
  const from = source ? serverHost(runtime, taskId, source) : ARCHIVE_HERE
  const to = target ? serverHost(runtime, taskId, target) : ARCHIVE_HERE
  let place: WorkspaceMoveDescription
  try {
    place = await onHost<WorkspaceMoveDescription>(runtime, from, {
      method: 'orchestration.workspaceMoveDescribe',
      params: { worktree: params.worktree },
      timeoutMs: DESCRIBE_TIMEOUT_MS,
      here: () => describeWorkspaceHere(runtime, params.worktree)
    })
    await precheckTarget(runtime, params, place, target, to)
  } catch (error) {
    db.taskStatus.updateTaskStatus(taskId, 'failed', messageOf(error))
    throw error
  }
  if (params.dryRun) {
    db.taskStatus.updateTaskStatus(
      taskId,
      'completed',
      `Checked: ${targetName} can take the workspace.`
    )
    return receipt(params, place, { checked: true, taskId })
  }
  const dispatchId = generateId('chatmv')
  const move = beginTaskMove(
    db,
    taskId,
    dispatchId,
    'moving',
    target?.environmentId ?? MOVE_TO_HERE
  )
  if (!move) {
    throw new OrchestrationError(
      'move_in_progress',
      'The workspace move could not begin.',
      NO_EFFECTS
    )
  }
  const ref = { taskId, dispatchId }
  const settle = (moved: boolean): Promise<WorkspaceSettleReceipt> => {
    const settleParams = { worktree: place.worktreeId, ...ref, moved }
    return onHost<WorkspaceSettleReceipt>(runtime, from, {
      method: 'orchestration.workspaceArchiveSettle',
      params: settleParams,
      timeoutMs: SETTLE_TIMEOUT_MS,
      here: () => settleWorkspaceMoveHere(runtime, settleParams)
    })
  }
  let restoreSent = false
  try {
    const sealParams = { worktree: place.worktreeId, ...ref, generation: move.generation }
    const sealed = await onHost<WorkspaceSealReceipt>(runtime, from, {
      method: 'orchestration.workspaceArchiveSeal',
      params: sealParams,
      timeoutMs: SEAL_TIMEOUT_MS,
      here: () => sealWorkspaceForMove(runtime, sealParams, null)
    })
    setTaskMovePhase(db, taskId, move.generation, 'sealed')
    await relayLatestTurn(runtime, ref, from, to)
    setTaskMovePhase(db, taskId, move.generation, 'starting')
    const restoreParams = {
      ...ref,
      generation: move.generation,
      kind: place.kind,
      name: place.name,
      terminals: sealed.closedTerminals,
      ...optional('repo', params.repo ?? place.repoSelector),
      ...optional('cloneUrl', place.cloneUrl),
      ...optional('group', place.group)
    }
    restoreSent = true
    const restored = await onHost<WorkspaceRestoreReceipt>(runtime, to, {
      method: 'orchestration.workspaceArchiveRestore',
      params: restoreParams,
      timeoutMs: RESTORE_TIMEOUT_MS,
      here: () => restoreWorkspaceHere(runtime, restoreParams)
    })
    finishTaskMove(db, taskId, move.generation, restored.worktreeId)
    const chats = await moveChatsInto(params, ctx, place, restored)
    const warnings = chats.failed.length > 0 ? [chatsLeftWarning(chats.failed.length)] : []
    if (place.stayingChats > 0) {
      warnings.push(
        `${place.stayingChats === 1 ? 'A chat' : `${place.stayingChats} chats`} here cannot move (another agent, or no conversation yet), so the workspace was kept here too.`
      )
    }
    // A chat that stayed still needs its worktree here; the source goes only when all followed.
    const settled =
      chats.failed.length === 0 && place.stayingChats === 0
        ? await settle(true).catch((error: unknown) => ({
            removed: false,
            warning: `The workspace here was not removed (${messageOf(error)}); remove it yourself.`
          }))
        : { removed: false, warning: null }
    if (settled.warning) {
      warnings.push(settled.warning)
    }
    db.taskStatus.updateTaskStatus(
      taskId,
      'completed',
      `Moved to ${targetName}: ${restored.path}${restored.branch ? ` on branch ${restored.branch}` : ''}.${warnings.length > 0 ? ` ${warnings.join(' ')}` : ''}`
    )
    return {
      ...receipt(params, place, { checked: false, taskId }),
      moved: true,
      worktreeId: restored.worktreeId,
      path: restored.path,
      branch: restored.branch,
      chats,
      terminals: restored.openedTerminals,
      sourceRemoved: settled.removed,
      warnings
    }
  } catch (error) {
    const unknownOutcome = restoreSent && target !== null && restoreOutcomeUnknown(error)
    const next = unknownOutcome
      ? ` ${targetName} did not answer, so the workspace may already be there: check ${targetName} before moving it again.`
      : ' The workspace stays here; its terminals were closed for the move.'
    const message = `${messageOf(error)}${next}`
    failTaskMove(db, taskId, move.generation, message, null)
    db.taskStatus.updateTaskStatus(taskId, 'failed', message)
    throw error instanceof OrchestrationError
      ? new OrchestrationError(error.code, message, error.data)
      : new Error(message)
  }
}

function receipt(
  params: MoveParams,
  place: WorkspaceMoveDescription,
  run: { checked: boolean; taskId: string }
): WorkspaceMoveReceipt {
  return {
    moved: false,
    checked: run.checked,
    taskId: run.taskId,
    to: params.to,
    kind: place.kind,
    worktreeId: null,
    path: null,
    branch: null,
    chats: { moved: 0, failed: [] },
    terminals: place.terminalHandles.length,
    sourceRemoved: false,
    warnings: []
  }
}
