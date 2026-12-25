import { randomUUID } from 'node:crypto'
import { WORKSPACE_SESSION, WORKSPACE_WORKER } from '../../../../../../../shared/bots/bot-group'
import {
  bindGroupWorker,
  inheritedWorkerOperation,
  verifyRetainedGroupWorker,
  workspaceWorker
} from '../../../../../../bots/bot-workspace-execution'
import { prepareWorkerStartCard } from '../../../../../orchestration/workers/launch/worker-start-card'
import {
  resolveStructuredWorkerIdentity,
  structuredWorkerSession
} from '../../../../../orchestration/terminal-authority/structured-sessions/structured-worker-authority'
import type { OrcaRuntimeService } from '../../../../../orca-runtime'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import type { LocalWorkerStartRequest, WorkerStartInput } from './worker-start-input'
export function assertLocalGroupWorker(
  startParams: WorkerStartInput,
  caller: LocalWorkerStartRequest['callerSession']
) {
  const session = caller?.kind === 'peer' ? undefined : caller?.sessionId
  if (
    startParams.on &&
    (session?.startsWith(WORKSPACE_SESSION) || session?.startsWith(WORKSPACE_WORKER))
  ) {
    throw new Error('Cannot verify the group workspace on another computer.')
  }
  if (startParams.origin !== undefined && startParams.on) {
    throw new OrchestrationError(
      'invalid_argument',
      "--item can't be combined with --on: worker-start --item starts workers on this computer, where the item is. No effects were applied.",
      { effectsApplied: false }
    )
  }
}
export function groupWorkerPlacement({
  callerSession,
  db,
  params,
  followUp
}: LocalWorkerStartRequest) {
  const session = callerSession?.kind === 'peer' ? undefined : callerSession?.sessionId
  const inherited = workspaceWorker(db, session, params.agent)
  if (
    inherited &&
    ((params.terminal && params.terminal !== followUp?.retainedChat?.handle) ||
      params.repo ||
      (params.worktree && params.worktree !== 'current' && params.worktree !== inherited))
  ) {
    throw new Error('This worker must use the original group workspace.')
  }
  return { session, inherited }
}
export function verifyGroupWorkerMode(
  args: LocalWorkerStartRequest,
  inherited: string | undefined,
  mode: string,
  agent: string | undefined,
  resolved?: string
) {
  if (!inherited) {
    return
  }
  const { parentPermission, followUp } = args
  if (
    mode !== 'structured' ||
    parentPermission?.mode !== 'ask' ||
    parentPermission.agent !== agent ||
    (followUp?.reopen && !followUp.retainedChat) ||
    followUp?.reopensTerminal ||
    groupWorkerPlacement(args).inherited !== inherited ||
    `id:${resolved}` !== inherited
  ) {
    throw new Error(
      'Cannot preserve the original group workspace and approval mode for this worker.'
    )
  }
}
export async function prepareLocalGroupWorkerStart(args: LocalWorkerStartRequest) {
  const { session, inherited } = groupWorkerPlacement(args)
  let operation: string | null = null
  const recordStart = await prepareWorkerStartCard(args.runtime, args.callerSession, (id) => {
    operation = inheritedWorkerOperation(args.db, session) ?? id
  })
  if (inherited && !operation) {
    throw new Error('Cannot verify the active group request.')
  }
  return { session, inherited, operation, recordStart }
}

export async function ensureRetainedGroupWorkerCustody(
  args: LocalWorkerStartRequest,
  inherited: string | undefined,
  session: string | undefined,
  operation: string | null | undefined
) {
  if (!args.followUp?.retainedChat) {
    return
  }
  await args.runtime.ensureStructuredAgentSessionHost()
  checkRetainedGroupWorkerCustody(args, inherited, session, operation)
}

export function checkRetainedGroupWorkerCustody(
  args: LocalWorkerStartRequest,
  inherited: string | undefined,
  session: string | undefined,
  operation: string | null | undefined
) {
  if (!inherited || !args.followUp?.retainedChat) {
    return
  }
  const { handle, ownerDispatchId } = args.followUp.retainedChat
  const identity = resolveStructuredWorkerIdentity(handle, args.db)
  const live = identity && structuredWorkerSession(identity)
  if (
    !session ||
    !operation ||
    !identity ||
    live?.kind !== 'here' ||
    live.sessionId !== identity.sessionId
  ) {
    throw new Error('Cannot verify the retained group worker.')
  }
  verifyRetainedGroupWorker(
    args.db,
    session,
    live.sessionId,
    operation,
    ownerDispatchId,
    args.followUp.of
  )
}

export type WorkerLaunchTarget = {
  groupSessionId?: string
  runtime: OrcaRuntimeService
  worktreeId: string
  agent: string
  dispatchId: string
  options?: Readonly<Record<string, string>>
}
export function workerSessionIdForGroup(args: WorkerLaunchTarget) {
  const sessionId = args.groupSessionId ? WORKSPACE_WORKER + randomUUID() : randomUUID()
  if (args.groupSessionId) {
    if (args.options?.permissionMode !== 'ask') {
      throw new Error('Worker approval policy could not be confirmed.')
    }
    bindGroupWorker(
      args.runtime.getOrchestrationDb(),
      args.groupSessionId,
      sessionId,
      args.dispatchId,
      args.worktreeId,
      args.agent
    )
  }

  return sessionId
}
