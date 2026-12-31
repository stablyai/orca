import type { StructuredAgentSessionHostContextSource } from './structured-agent-session-host-contexts'
import { currentPlacement } from '../../../provider-relay/provider-relay-placed-records'
import {
  launchedAgentSessionAccount,
  type AgentSessionLaunchAccountProof
} from '../../../runtime/agent-session/ownership/agent-session-owner-proof'
import { hostCanStartRecord } from '../providers/structured-agent-session-provider-support'
import { agentSessionLeaseAdmitsWriter } from '../../../../shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { captureMoveQueue, MoveTurn } from './structured-agent-session-account-move-queue'
import { structuredAgentAccountRoute } from '../../../runtime/agent-session/launch/structured-agent-account-route'
import { isDeepStrictEqual } from 'node:util'
import type { TargetAccount } from '../../../runtime/agent-session/launch/structured-agent-account-route'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionCloseEvidence } from '../providers/structured-agent-session-adapter-stop'
import type { RestartAccountCheck } from '../providers/structured-agent-session-adapter'
import type {
  StructuredAgentSessionHostDeps as Deps,
  StructuredAgentSessionHostSession as Session,
  StructuredAgentSessionProviderChildIdentity as Child
} from './structured-agent-session-host-types'
import { sameProviderChild } from './structured-agent-session-provider-child'
import { getOrcadStopTerminalAdmission } from '../../../orcad/host-lifecycle/managed-stop/orcad-stop-terminal-admission'

const updateBlocksMove = (turn?: MoveTurn) =>
  Boolean(turn && getOrcadStopTerminalAdmission()?.isClosed())

export function moveAuthority(record?: AgentSessionRecord | null) {
  return (
    record && {
      provider: record.provider,
      location: record.location,
      providerHandleChain: record.providerHandleChain,
      launchedAccount: record.launchedAccount,
      pendingAccountMove: record.pendingAccountMove,
      lastRunPlacement: record.lastRunPlacement,
      lease: { ...record.lease, lastRenewedAt: undefined, leaseDeadlineAt: undefined }
    }
  )
}

export type RestartSelection = { messageId: string; cardId?: string } & (
  | { current: RestartAccountCheck }
  | ReturnType<typeof bindTarget>
)

type Proof = { session: Session; child?: Child; account?: AgentSessionRecord['launchedAccount'] }
const proofs = new WeakMap<TargetAccount, Proof>()

export function bindTarget(session: Session, target: TargetAccount) {
  if (proofs.has(target)) {
    throw new Error('agent_session_ownership_unknown')
  }
  proofs.set(target, { session })
  return { targetAccount: target, verifiedSuccessor: verifiedSuccessor.bind(null, target) }
}

export function recordSuccessor(
  target: TargetAccount,
  record: AgentSessionRecord,
  generation: string,
  launchAccount: AgentSessionLaunchAccountProof,
  fence: number
) {
  const proof = proofs.get(target)
  if (!proof) {
    return
  }
  if (
    proof.session.journal.identity.sessionId !== record.sessionId ||
    (proof.child &&
      (fence <= proof.child.fence ||
        (proof.session.child && sameProviderChild(proof.session.child, proof.child)))) ||
    !target.current() ||
    !record.launchedAccount ||
    !generation ||
    record.lease.runtimeFence !== fence ||
    !agentSessionLeaseAdmitsWriter(record.lease) ||
    !isDeepStrictEqual(
      record.launchedAccount,
      launchedAgentSessionAccount(record, { launchAccount, fence })
    )
  ) {
    throw new Error('agent_session_ownership_unknown')
  }
  proof.child = { fence: record.lease.runtimeFence, generation }
  proof.account = record.launchedAccount
}

export function verifiedSuccessor(
  target: TargetAccount,
  session: Session,
  record: AgentSessionRecord | null | undefined
) {
  const proof = proofs.get(target)
  const child = session.child
  return !!(
    proof?.child &&
    proof.session === session &&
    child &&
    !child.close &&
    sameProviderChild(child, proof.child) &&
    record?.lease.runtimeFence === child.fence &&
    agentSessionLeaseAdmitsWriter(record.lease) &&
    isDeepStrictEqual(proof.account, record.launchedAccount) &&
    isDeepStrictEqual(child.accountHome, proof.account?.accountHome) &&
    target.current()
  )
}
export type Result =
  | { outcome: 'assigned' | 'continued' | 'superseded' | 'failed' }
  | { outcome: 'refused'; reason: string }
  | { outcome: 'interrupted-unconfirmed'; exitProven: true; reason: 'resume-unconfirmed' }
  | { outcome: 'interrupted-without-resume'; exitProven: boolean; reason: string }
export type WorkerMove = {
  assigned: boolean
  lateRefusal?: () => void
  current: () => boolean
  finish: (result: Result, status: 'lost' | 'refused' | 'interrupted' | 'silent') => void
}

export type AccountMove = {
  beginChatWorkerMove?: (input: AccountMove) => WorkerMove | null
  record: AgentSessionRecord
  child?: Child
  queue?: Awaited<ReturnType<typeof captureMoveQueue>>
  /** The turn a person agreed to interrupt. Any other work finishes before the chat moves. */
  turn?: MoveTurn
  facts: Omit<NonNullable<Parameters<typeof structuredAgentAccountRoute>[1]>, 'attempt' | 'live'>
  accountId: string | null
  operationId: string
  deadline: number
  signal: AbortSignal
  current: () => boolean
  hasActiveWorkerDispatch: (id: string) => boolean
}

export const moving = new WeakMap<
  object,
  {
    send: (queued: boolean) => void
    cancel: AbortController
    turn?: MoveTurn
    /** The id of its move to another computer: any Stop of this chat is a Stop of the move. */
    chatMove?: string
    /** A message taken while its stop runs is handed back, so it doesn't end the move. */
    stopping?: boolean
    /** What the agent's close for that move reported. */
    closed?: AgentSessionCloseEvidence
  }
>()
export function workerMoveCurrent(input: AccountMove, deps: Deps, worker?: WorkerMove | null) {
  if (worker?.assigned) {
    return worker.current()
  }
  return (
    !input.hasActiveWorkerDispatch(input.record.sessionId) &&
    !deps.hasOpenDispatch?.(input.record) &&
    (worker?.current() ?? true)
  )
}

export function admitMove(
  input: AccountMove,
  deps: Deps,
  session?: Session,
  worker?: WorkerMove | null
): Result | undefined {
  const { record, child, turn, facts, accountId, operationId } = input
  if (!workerMoveCurrent(input, deps, worker)) {
    return { outcome: 'refused', reason: 'worker-changed' }
  }
  if (
    !hostCanStartRecord(deps, record) ||
    record.location.executionHostId !== LOCAL_EXECUTION_HOST_ID ||
    record.location.wslDistro !== null
  ) {
    return { outcome: 'refused', reason: 'unsupported-host' }
  }
  if (!record.providerHandleChain.length || (turn && !turn.userItemId)) {
    return { outcome: 'refused', reason: 'no-resumable-history' }
  }
  if (!/^\d{13}-[0-9a-f]{32}$/.test(operationId)) {
    return { outcome: 'refused', reason: 'invalid-operation' }
  }
  if (
    structuredAgentAccountRoute(record, { ...facts, live: false, attempt: { accountId } }).kind !==
    'account'
  ) {
    return { outcome: 'refused', reason: 'account-unavailable' }
  }
  if (session?.restartSelection || !!session?.child !== !!child || (turn && !child)) {
    return { outcome: 'superseded' }
  }
  if (updateBlocksMove(turn)) {
    return { outcome: 'refused', reason: 'update-in-progress' }
  }
  return undefined
}

export async function stopWriter(
  h: Pick<StructuredAgentSessionHostContextSource, 'sessions' | 'lifetime' | 'deps'>,
  input: AccountMove,
  unchanged: () => boolean
) {
  const { child, record, turn } = input
  const id = record.sessionId
  const session = h.sessions.get(id)
  const writer = session?.child
  if (
    !session ||
    !writer ||
    updateBlocksMove(turn) ||
    (!h.deps.adapter.disposeSession && !h.deps.adapter.closeSession) ||
    !child?.generation ||
    writer.phase !== 'ready' ||
    !sameProviderChild(writer, child) ||
    child.fence !== record.lease.runtimeFence ||
    !agentSessionLeaseAdmitsWriter(record.lease) ||
    currentPlacement(record)?.fence !== child.fence
  ) {
    return false
  }
  const cause = turn ? 'host-stop' : 'evict'
  await h.lifetime.stopAgent(id, {
    cause,
    ...(turn ? { asked: true } : { resting: true }),
    onlyIf: () => !updateBlocksMove(turn) && session.child === writer && unchanged()
  })
  const end = session.lastEndedChild
  return !!(end?.rootGone && end.cause === cause && sameProviderChild(end, child))
}
