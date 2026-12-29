import type { RpcSendParamsExcept } from '#shared/rpc-contract/rpc-send-params'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { AgentJournalCursor } from '../../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalSubmission } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionQueuedSendReceipt } from '../../../../../shared/agent-session/agent-session-wire'
import {
  AGENT_SESSION_MESSAGE_TOO_LARGE_PARTS,
  agentSessionWriteNoticeParts,
  agentSessionWriteNotDoneParts
} from '../../../../../shared/agent-session/failures/agent-session-refusal-notice'
import type { AgentSessionWriteNoticePart } from '../../../../../shared/agent-session/failures/agent-session-write-notice-copy'
import { structuredAgentSessionMessageSendMutation } from '../../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { structuredAgentSessionBlocksTooLarge } from '../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-message-params'
import { isStructuredAgentId } from '../../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import {
  AGENT_SESSION_DELAYED_SEND_CAPABILITY,
  AGENT_SESSION_SEND_SKILLS_RUNTIME_CAPABILITY
} from '../../../../../shared/agent-session/lifecycle/operations/agent-session-create-capabilities'
import {
  structuredAgentSessionSendEvidence,
  type StructuredAgentSessionSendAnswer,
  type StructuredAgentSessionSendEvidence
} from '../../../../../shared/agent-session/requests/structured-agent-session-send-evidence'
import { checkStructuredMessageHost } from '@/lib/agent-session/messaging/structured-message-host'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { isRuntimeCompatBlockError } from '@/runtime/rpc/compatibility/runtime-protocol-compat'
import {
  agentSessionThrownFailure,
  readAgentSessionErrorRefusal,
  type AgentSessionWriteFailure
} from '../../../../../shared/agent-session/failures/agent-session-write-failure'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import { structuredAgentSessionHostSupports } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-support'
import type { StructuredAgentSessionPendingSend } from './structured-agent-session-pending-sends'
import { answersAsTeammateDevice } from '@/runtime/hosts/teammate-views/teammate-view-environment'
import { SHARED_BOT_HOST_ERRORS } from '../../../../../shared/bots/shared-with-me/shared-bot-hosts'
// Only agentSession.send mutates; stops during earlier local/read-only work prove the request never went out.

const fences = new Map<string, number>()

export function noteStructuredAgentSessionFence(sessionId: string, fence: number | null): void {
  if (fence !== null) {
    fences.set(sessionId, fence)
  }
}

export function forgetStructuredAgentSessionFence(sessionId: string): void {
  fences.delete(sessionId)
}

export function resetStructuredAgentSessionFencesForTests(): void {
  fences.clear()
}

async function knownFence(target: RuntimeClientTarget, sessionId: string): Promise<number | null> {
  const known = fences.get(sessionId)
  if (known !== undefined) {
    return known
  }
  // Current hosts ignore it; an older host checks it, so read the one it serves now.
  const history = await callStructuredAgentSession(target, 'agentSession.history', {
    sessionId,
    direction: 'tail',
    limit: 1
  })
  const fence = history.page.fence ?? (!history.ok ? history.fence : undefined)
  if (typeof fence !== 'number') {
    return null
  }
  fences.set(sessionId, fence)
  return fence
}

export type StructuredAgentSessionSendAttempt =
  | {
      kind: 'answered'
      evidence: StructuredAgentSessionSendEvidence
      submission: AgentJournalSubmission | null
      queuedState: AgentSessionQueuedSendReceipt['state'] | null
      cursor: AgentJournalCursor | null
      /** The refusal a thrown answer carried: what the host said, though it proves nothing. */
      thrownRefusal: AgentSessionWriteFailure | null
    }
  /** It failed before its request went out, so nothing was sent: why, in the composer's words. */
  | { kind: 'not-sent'; parts: AgentSessionWriteNoticePart[] }
  /** Held in Orca Cloud for a shared agent's host that is away, until that host records it. */
  | { kind: 'held' }

const NOT_SENT = agentSessionWriteNotDoneParts('composer-send')

/** The code a remote call gets when its environment's pairing or identity changed under it. */
const RUNTIME_ENVIRONMENT_CHANGED = 'runtime_environment_changed'

/** Explain pre-request compatibility blocks, host refusals or lost contact as not sent. */
function notSentParts(error: unknown): AgentSessionWriteNoticePart[] {
  if (isRuntimeCompatBlockError(error) && error instanceof Error) {
    return [{ text: error.message }, 'notDoneSend']
  }
  const rpcCode = error instanceof RuntimeRpcCallError ? error.code : undefined
  return readAgentSessionErrorRefusal(error)
    ? agentSessionWriteNoticeParts(agentSessionThrownFailure(error, rpcCode), 'composer-send')
    : ['unreachable', ...NOT_SENT]
}

/** A shared agent's host that wasn't reached: held for it, or why nothing was. */
function sharedBotHostAnswer(error: unknown): StructuredAgentSessionSendAttempt | null {
  if (!(error instanceof RuntimeRpcCallError)) {
    return null
  }
  switch (error.code) {
    case SHARED_BOT_HOST_ERRORS.held:
      return { kind: 'held' }
    case SHARED_BOT_HOST_ERRORS.tooLarge:
    case SHARED_BOT_HOST_ERRORS.unshared:
    case SHARED_BOT_HOST_ERRORS.failed:
      return { kind: 'not-sent', parts: [{ text: error.message }] }
    case SHARED_BOT_HOST_ERRORS.offline:
      return { kind: 'not-sent', parts: [{ text: error.message }, 'notDoneSend'] }
    default:
      return null
  }
}

function hostAcceptsTimers(target: RuntimeClientTarget) {
  return (
    target.kind === 'local' ||
    structuredAgentSessionHostSupports(target, AGENT_SESSION_DELAYED_SEND_CAPABILITY)
  )
}

function sendBlocked(
  entry: StructuredAgentSessionPendingSend,
  fence: number | null,
  shared: boolean
) {
  return (
    (entry.delayDeadline !== undefined && Date.now() > entry.delayDeadline) ||
    (fence === null && !shared)
  )
}

/** Null when the send was abandoned (a Stop, its deadline, the journal settling it) meanwhile. */
export async function attemptStructuredAgentSessionSend(args: {
  entry: StructuredAgentSessionPendingSend
  target: RuntimeClientTarget
  beforeIssue: () => void
  abandoned: () => boolean
  reconcile: (uncertain: boolean) => void
}): Promise<StructuredAgentSessionSendAttempt | null> {
  const { entry, target } = args
  // Measured as the host measures it, so a message it would refuse comes back saying why.
  if (structuredAgentSessionBlocksTooLarge(entry.body.blocks)) {
    return { kind: 'not-sent', parts: [...AGENT_SESSION_MESSAGE_TOO_LARGE_PARTS] }
  }
  // A shared agent's host takes no fence, and needs no read first while it is away.
  const shared = answersAsTeammateDevice(target)
  let fence: number | null
  let body = entry.body
  const sendOptionsAgent =
    entry.optionsAgent && isStructuredAgentId(entry.optionsAgent) ? entry.optionsAgent : undefined
  try {
    // A shared host is checked by its share (and holds the message while away), not by a probe.
    if (target.kind === 'environment' && !shared) {
      await checkStructuredMessageHost(
        target.environmentId,
        entry.dispatchQueuedAt ?? entry.queuedAt
      )
    }
    if (entry.delayed && !(await hostAcceptsTimers(target))) {
      return { kind: 'not-sent', parts: NOT_SENT }
    }
    fence = shared ? null : await knownFence(target, entry.sessionId)
    if (
      body.skills?.length &&
      !(await structuredAgentSessionHostSupports(
        target,
        AGENT_SESSION_SEND_SKILLS_RUNTIME_CAPABILITY
      ))
    ) {
      const { skills: _skills, ...compatibleBody } = body
      body = compatibleBody
    }
    // Commit the timer only after all host, capability and fence waits, just before RPC issue.
    if (entry.issueTimer && !args.abandoned() && !(await entry.issueTimer())) {
      return { kind: 'not-sent', parts: NOT_SENT }
    }
  } catch (error) {
    return args.abandoned() ? null : { kind: 'not-sent', parts: notSentParts(error) }
  }
  if (args.abandoned()) {
    return null
  }
  // The host check, an upload or a previous send can span a sleep after the timer rang.
  if (sendBlocked(entry, fence, shared)) {
    return { kind: 'not-sent', parts: NOT_SENT }
  }
  args.beforeIssue()
  const params = structuredAgentSessionMessageSendMutation({
    sessionId: entry.sessionId,
    clientOperationId: entry.clientMessageId,
    expectedRuntimeFence: fence,
    body,
    ...(entry.delayed ? { delayed: entry.delayed } : {}),
    ...(entry.delivery ? { delivery: entry.delivery } : {}),
    ...(entry.options ? { options: entry.options } : {}),
    ...(entry.selection !== undefined ? { selection: entry.selection } : {}),
    ...(sendOptionsAgent ? { optionsAgent: sendOptionsAgent } : {}),
    ...(entry.targetSelection ? { targetSelection: entry.targetSelection } : {}),
    ...(entry.usageLimitContinuationOfTurnItemId
      ? { usageLimitContinuationOfTurnItemId: entry.usageLimitContinuationOfTurnItemId }
      : {})
  }) satisfies RpcSendParamsExcept<'agentSession.send', 'targetSelection'>
  // Its `targetSelection` is not checked: a saved pick's permission mode is any text.
  let answer: StructuredAgentSessionSendAnswer
  try {
    const result =
      target.kind === 'environment'
        ? await callStructuredAgentSession<RpcResultByMethod['agentSession.send']>(
            target,
            'agentSession.send',
            params,
            {
              skipCompatibilityCheck: true
            }
          )
        : await callStructuredAgentSession<RpcResultByMethod['agentSession.send']>(
            target,
            'agentSession.send',
            params
          )
    answer = { kind: 'result', result }
  } catch (error) {
    // Re-pairing errors are raised before forwarding, proving the request never went out.
    if (error instanceof RuntimeRpcCallError && error.code === RUNTIME_ENVIRONMENT_CHANGED) {
      args.reconcile(false)
      return { kind: 'not-sent', parts: notSentParts(error) }
    }
    const sharedAnswer = shared ? sharedBotHostAnswer(error) : null
    if (sharedAnswer) {
      args.reconcile(false)
      return sharedAnswer
    }
    answer = {
      kind: 'thrown',
      error,
      rpcCode: error instanceof RuntimeRpcCallError ? error.code : undefined
    }
  }
  args.reconcile(structuredAgentSessionSendEvidence(answer).kind === 'uncertain')
  // A recorded reply can still reconcile retained input after its caller's deadline.
  const value = answer.kind === 'result' && answer.result.ok ? answer.result.value : null
  return {
    kind: 'answered',
    evidence: structuredAgentSessionSendEvidence(answer),
    submission: value && 'submission' in value ? value.submission : null,
    queuedState: value && 'queued' in value ? value.queued.state : null,
    cursor: answer.kind === 'result' && answer.result.ok ? answer.result.cursor : null,
    thrownRefusal:
      answer.kind === 'thrown' && readAgentSessionErrorRefusal(answer.error)
        ? agentSessionThrownFailure(answer.error, answer.rpcCode)
        : null
  }
}
