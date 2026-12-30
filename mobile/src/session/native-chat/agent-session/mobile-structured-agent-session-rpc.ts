import type { AgentSessionMutationResult } from '../../../../../src/shared/agent-session/agent-session-wire'
import type * as z from 'zod'
import type { RpcResultByMethod } from '../../../../../src/shared/rpc-contract/rpc-result-by-method'
import type { RpcSendParams } from '../../../../../src/shared/rpc-contract/rpc-send-params'
import type { TypedReplyMethod } from '../../../../../src/shared/rpc-contract/rpc-typed-call'
import type { MutationEnvelope } from '../../../../../src/shared/rpc-contract/structured-agent-session/structured-agent-session-mutation-envelope'
import type {
  StructuredAgentSessionWriteFields,
  StructuredAgentSessionWriteMethod,
  StructuredAgentSessionWriteValue
} from '../../../../../src/shared/rpc-contract/structured-agent-session/structured-agent-session-write-method'
import type { StructuredAgentSessionTargetSelection } from '../../../../../src/shared/agent-session/requests/structured-agent-session-send-mutation'
import { SHARED_BOT_HOST_ERRORS } from '../../../../../src/shared/bots/shared-with-me/shared-bot-hosts'
import { RpcRefusedError } from '../../../transport/rpc/rpc-refused-error'
import type {
  AgentSessionWireRefusalCode,
  AgentSessionRefusalReference
} from '../../../../../src/shared/agent-session/failures/agent-session-wire-refusals'
import type { AgentJournalCursor } from '../../../../../src/shared/agent-session/journal/agent-session-journal-identity'
import { structuredAgentSessionPayloadFingerprint } from '../../../../../src/shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { agentSessionWriteNoticeParts } from '../../../../../src/shared/agent-session/failures/agent-session-refusal-notice'
import {
  agentSessionRefusalFailure,
  agentSessionThrownFailure,
  agentSessionWriteKindForMethod,
  readAgentSessionErrorRefusal,
  type AgentSessionWriteFailure,
  type AgentSessionWriteKind
} from '../../../../../src/shared/agent-session/failures/agent-session-write-failure'
import { mobileAgentSessionWriteNoticeText } from './agent-session-write-notice-copy'
import { structuredSessionOperationId } from './structured-session-operation-id'
import { isRpcDeliveryUnknown } from '../../../transport/rpc/rpc-delivery-ambiguity'
import { trackHostRequest } from '../../../query/host-request-stall'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { isLogicalClientCutoverError } from '../../../transport/connection/logical-client-cutover-error'
import { MOBILE_NATIVE_CHAT_MIN_WRITE_TIMEOUT_MS } from '../composer/delivery/mobile-native-chat-send'
import { translate } from '../../../i18n/mobile-i18n'
import { queueBatchBlockText } from '../../../../../src/shared/agent-session/requests/agent-session-queued-message-wire'
import { QUEUE_BATCH_METHOD } from '../../../../../src/shared/agent-session/view/structured-agent-session-queue-batch'

export const STRUCTURED_SEND_TIMEOUT_MS = 15_000

export type StructuredAgentSessionMutationCallResult<TValue> =
  | { status: 'accepted'; value: TValue; cursor?: AgentJournalCursor }
  | {
      status: 'refused'
      code: AgentSessionWireRefusalCode
      message: string
      failure: AgentSessionWriteFailure
    }
  | {
      status: 'failed'
      message: string
      failure: AgentSessionWriteFailure
      /** The code a shared agent's away host was answered with here (`SHARED_BOT_HOST_ERRORS`). */
      sharedHostCode?: string
    }
  | { status: 'unknown' }

export type StructuredAgentSessionMutationResult<TValue> =
  | { status: 'accepted'; value: TValue; sameFence: boolean }
  /** `failure`: why the host refused, when it answered. */
  | { status: 'rejected'; failure?: AgentSessionWriteFailure }
  | { status: 'unknown' }

/** A saved pick may name a permission mode only a newer host knows; the host checks it. */
export type MobileAgentSessionWriteFields<Method extends StructuredAgentSessionWriteMethod> =
  HoldingAnyMode<StructuredAgentSessionWriteFields<Method>>

type HoldingAnyMode<Fields> = {
  [Field in keyof Fields]: Field extends 'targetSelection'
    ? StructuredAgentSessionTargetSelection | Extract<Fields[Field], null | undefined>
    : Fields[Field]
}

export type StructuredAgentSessionMutate = <Method extends StructuredAgentSessionWriteMethod>(
  method: Method,
  fingerprintMethod: string,
  fields: MobileAgentSessionWriteFields<Method>
) => Promise<StructuredAgentSessionMutationResult<StructuredAgentSessionWriteValue<Method>>>

export function agentSessionReadFailureRefusal(failure: unknown) {
  return readAgentSessionErrorRefusal(
    typeof failure === 'object' && failure !== null && 'error' in failure ? failure.error : failure
  )
}

/** `hostUpdate`: the chat's computer's shared update line, so a too-old computer is named. */
export function agentSessionReadRefusalText(
  refusal: AgentSessionRefusalReference,
  hostUpdate?: string
): string {
  return mobileAgentSessionWriteNoticeText(
    agentSessionWriteNoticeParts(agentSessionRefusalFailure(refusal), 'read-history'),
    translate,
    hostUpdate
  )
}

const TRACKED_AGENT_SESSION_READS = new Set([
  'agentSession.history',
  'agentSession.options',
  'agentSession.currentRequests',
  'agentSession.modelCatalog',
  'agentSession.accountUsage'
])

type AgentSessionCallOptions = { failWhenDisconnected?: boolean; signal?: AbortSignal }

export async function callAgentSession<Method extends TypedReplyMethod>(
  client: RpcClient,
  method: Method,
  params: RpcSendParams<Method>,
  timeoutMs?: number,
  options?: AgentSessionCallOptions
): Promise<RpcResultByMethod[Method]>
export async function callAgentSession<Method extends StructuredAgentSessionWriteMethod>(
  client: RpcClient,
  method: Method,
  params: { envelope: z.input<typeof MutationEnvelope> } & MobileAgentSessionWriteFields<Method>,
  timeoutMs?: number
): Promise<AgentSessionMutationResult<StructuredAgentSessionWriteValue<Method>>>
export async function callAgentSession(
  client: RpcClient,
  method: TypedReplyMethod,
  params: unknown,
  timeoutMs = STRUCTURED_SEND_TIMEOUT_MS,
  options?: AgentSessionCallOptions
): Promise<unknown> {
  const pending = client.sendRequest(method, params, {
    timeoutMs,
    budgetSpansConnect: true,
    ...(options?.failWhenDisconnected ? { failWhenDisconnected: true } : {}),
    ...(options?.signal ? { signal: options.signal } : {})
  })
  const response = await (TRACKED_AGENT_SESSION_READS.has(method)
    ? trackHostRequest(client, pending)
    : pending)
  if (!response.ok) {
    throw new RpcRefusedError(response.error.code, response.error.message, response.error.data)
  }
  return response.result
}

export function timeoutForDeadline(deadline: number | undefined): number | null {
  if (deadline === undefined) {
    return STRUCTURED_SEND_TIMEOUT_MS
  }
  const timeoutMs = deadline - Date.now()
  return timeoutMs >= MOBILE_NATIVE_CHAT_MIN_WRITE_TIMEOUT_MS ? timeoutMs : null
}

/** A refused phone send goes back into the composer; there is no Retry control. */
function phoneWriteKind(
  fingerprintMethod: string,
  fields: Record<string, unknown>
): AgentSessionWriteKind {
  if (fingerprintMethod === QUEUE_BATCH_METHOD) {
    return 'send'
  }
  const write = agentSessionWriteKindForMethod(fingerprintMethod, fields)
  return write === 'send' ? 'composer-send' : write
}

export async function requestStructuredAgentSessionMutation<
  Method extends StructuredAgentSessionWriteMethod
>(args: {
  client: RpcClient
  method: Method
  fingerprintMethod: string
  sessionId: string
  /** Null only for a host that takes no fence (`sendsWithoutFence`). */
  expectedRuntimeFence: number | null
  fields: MobileAgentSessionWriteFields<Method>
  clientOperationId?: string
  timeoutMs?: number
  agentName?: string
  /** The chat's computer's shared update line, so a refusal only an update fixes names it. */
  hostUpdate?: string
}): Promise<StructuredAgentSessionMutationCallResult<StructuredAgentSessionWriteValue<Method>>> {
  const {
    client,
    method,
    fingerprintMethod,
    sessionId,
    expectedRuntimeFence,
    fields,
    clientOperationId,
    timeoutMs,
    agentName,
    hostUpdate
  } = args
  const context = agentName ? { agentName } : {}
  try {
    const result = await callAgentSession(
      client,
      method,
      {
        envelope: {
          sessionId,
          clientOperationId: clientOperationId ?? structuredSessionOperationId(),
          expectedRuntimeFence,
          payloadFingerprint: structuredAgentSessionPayloadFingerprint({
            method: fingerprintMethod,
            sessionId,
            fields
          })
        },
        ...fields
      },
      timeoutMs
    )
    if (
      !result.ok &&
      (method === 'agentSession.cancel' ||
        method === 'agentSession.conversationCommand' ||
        method === QUEUE_BATCH_METHOD) &&
      result.refusal.code === 'agent_session_operation_unknown'
    ) {
      return { status: 'unknown' }
    }
    if (result.ok) {
      return { status: 'accepted', value: result.value, cursor: result.cursor }
    }
    const failure = agentSessionRefusalFailure(result.refusal)
    return {
      status: 'refused',
      code: result.refusal.code,
      message:
        ((method === QUEUE_BATCH_METHOD || method === 'agentSession.queuedMessageSend') &&
        result.refusal.code === 'agent_session_operation_invalid'
          ? queueBatchBlockText(result.refusal.message, translate)
          : undefined) ??
        mobileAgentSessionWriteNoticeText(
          agentSessionWriteNoticeParts(failure, phoneWriteKind(fingerprintMethod, fields), context),
          translate,
          hostUpdate
        ),
      failure
    }
  } catch (error) {
    const shared = sharedHostSendAnswer(error)
    if (shared) {
      return shared
    }
    const answered =
      error instanceof RpcRefusedError ? agentSessionThrownFailure(error, error.code) : null
    if (answered && answered.kind !== 'unconfirmed') {
      // The host turned the request away before running it; its text is written for a log.
      return {
        status: 'failed',
        message: mobileAgentSessionWriteNoticeText(
          agentSessionWriteNoticeParts(
            answered,
            phoneWriteKind(fingerprintMethod, fields),
            context
          ),
          translate,
          hostUpdate
        ),
        failure: answered
      }
    }
    if (
      isRpcDeliveryUnknown(error) ||
      isLogicalClientCutoverError(error) ||
      error instanceof RpcRefusedError
    ) {
      return { status: 'unknown' }
    }
    return {
      status: 'failed',
      message: mobileAgentSessionWriteNoticeText(
        agentSessionWriteNoticeParts({ kind: 'failed' }, phoneWriteKind(fingerprintMethod, fields)),
        translate
      ),
      failure: { kind: 'failed' }
    }
  }
}

/** A send to a shared agent's host that is away: held for it, or why it couldn't be. */
function sharedHostSendAnswer(error: unknown): {
  status: 'failed'
  message: string
  failure: AgentSessionWriteFailure
  sharedHostCode: string
} | null {
  const codes: readonly string[] = Object.values(SHARED_BOT_HOST_ERRORS)
  return error instanceof RpcRefusedError && codes.includes(error.code)
    ? {
        status: 'failed',
        message: error.message,
        failure: { kind: 'failed' },
        sharedHostCode: error.code
      }
    : null
}
