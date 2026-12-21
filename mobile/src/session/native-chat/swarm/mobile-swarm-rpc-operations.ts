import * as z from 'zod'
import type {
  AntigravitySwarmMemberTranscriptResult,
  AntigravitySwarmMessagesResult,
  AntigravitySwarmReadError,
  AntigravitySwarmReadResult,
  AntigravitySwarmStreamEvent,
  SwarmBoardMessage,
  SwarmDelta,
  SwarmSnapshot,
  SwarmTarget
} from '../../../../../src/shared/antigravity-swarm/antigravity-swarm-types'
import { isMobileMethodUnavailableError } from '../../../transport/rpc/mobile-method-unavailable'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../../transport/rpc/rpc-operation-result-reader'

export const MOBILE_SWARM_DEFAULT_TAIL = 150
export const MOBILE_SWARM_UNAVAILABLE_ERROR: AntigravitySwarmReadError = 'unavailable'
const MOBILE_SWARM_PAGE_LIMIT = 150
const MOBILE_SWARM_RPC_TIMEOUT_MS = 15_000

const readErrorSchema = z.enum(['session_not_found', 'unsupported_location', 'unavailable'])
const memberStatusSchema = z.enum(['working', 'waiting', 'stopped', 'killed'])

const transcriptEntrySchema = z.object({
  stepIndex: z.number(),
  type: z.string(),
  status: z.string(),
  summary: z.string(),
  text: z.string().optional(),
  thinking: z.string().optional(),
  toolNames: z.array(z.string()).optional(),
  error: z.string().optional()
})

const memberTranscriptReplySchema = z.union([
  z.object({
    ok: z.literal(true),
    memberName: z.string(),
    conversationId: z.string(),
    model: z.string().optional(),
    status: memberStatusSchema,
    totalSteps: z.number(),
    entries: z.array(transcriptEntrySchema),
    hasMore: z.boolean()
  }),
  z.object({
    ok: z.literal(false),
    error: z.enum(['session_not_found', 'unsupported_location', 'unavailable', 'member_not_found'])
  })
])

const genericReplySchema = z.union([
  z.object({ ok: z.literal(true) }).passthrough(),
  z.object({ ok: z.literal(false), error: readErrorSchema })
])

const mobileSwarmReadOp = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'antigravitySwarm.read',
    method: 'antigravitySwarm.read',
    acceptance: 'object-result-or-null',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('antigravity-swarm-read', genericReplySchema)
  })
)

const mobileSwarmMessagesOp = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'antigravitySwarm.messages',
    method: 'antigravitySwarm.messages',
    acceptance: 'object-result-or-null',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('antigravity-swarm-messages', genericReplySchema)
  })
)

const mobileSwarmMemberTranscriptOp = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'antigravitySwarm.memberTranscript',
    method: 'antigravitySwarm.memberTranscript',
    acceptance: 'object-result-or-null',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('antigravity-swarm-member-transcript', memberTranscriptReplySchema)
  })
)

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isSwarmSnapshot(value: unknown): value is SwarmSnapshot {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    Array.isArray(value.members) &&
    Array.isArray(value.messages)
  )
}

function isSwarmDelta(value: unknown): value is SwarmDelta {
  return (
    isRecord(value) &&
    typeof value.rosterKey === 'string' &&
    Array.isArray(value.members) &&
    Array.isArray(value.messages)
  )
}

function isBoardMessageArray(value: unknown): value is SwarmBoardMessage[] {
  return (
    Array.isArray(value) && value.every((item) => isRecord(item) && typeof item.seq === 'number')
  )
}

export function isMobileSwarmStreamEvent(value: unknown): value is AntigravitySwarmStreamEvent {
  if (!isRecord(value)) {
    return false
  }
  if (value.type === 'error') {
    return typeof value.reason === 'string' && value.reason.length > 0
  }
  return value.type === 'snapshot' || value.type === 'delta' || value.type === 'none'
}

function toReadResult(
  raw: z.output<typeof genericReplySchema> | null
): AntigravitySwarmReadResult | null {
  if (!raw) {
    return null
  }
  if (!raw.ok) {
    const error: AntigravitySwarmReadError = raw.error
    return { ok: false, error }
  }
  const status = raw.status
  if (status !== 'none' && status !== 'unchanged' && status !== 'snapshot' && status !== 'delta') {
    return null
  }
  return {
    ok: true,
    status,
    ...(typeof raw.etag === 'string' ? { etag: raw.etag } : {}),
    ...(typeof raw.rosterKey === 'string' ? { rosterKey: raw.rosterKey } : {}),
    ...(isSwarmSnapshot(raw.snapshot) ? { snapshot: raw.snapshot } : {}),
    ...(isSwarmDelta(raw.delta) ? { delta: raw.delta } : {})
  }
}

function toMessagesResult(
  raw: z.output<typeof genericReplySchema> | null
): AntigravitySwarmMessagesResult | null {
  if (!raw) {
    return null
  }
  if (!raw.ok) {
    return { ok: false, error: raw.error }
  }
  if (typeof raw.rosterKey !== 'string') {
    return null
  }
  return {
    ok: true,
    rosterKey: raw.rosterKey,
    ...(raw.stale === true ? { stale: true } : {}),
    ...(raw.notFound === true ? { notFound: true } : {}),
    ...(typeof raw.offset === 'number' ? { offset: raw.offset } : {}),
    ...(typeof raw.before === 'number' ? { before: raw.before } : {}),
    ...(typeof raw.totalMessages === 'number' ? { totalMessages: raw.totalMessages } : {}),
    ...(isBoardMessageArray(raw.messages) ? { messages: raw.messages } : {})
  }
}

export function subscribeMobileSwarmStream(
  client: RpcClient,
  target: SwarmTarget,
  onEvent: (event: AntigravitySwarmStreamEvent) => void,
  onFallbackPoll: () => void
): () => void {
  try {
    return client.subscribe(
      'antigravitySwarm.subscribe',
      { target, tail: MOBILE_SWARM_DEFAULT_TAIL },
      (raw) => {
        if (isMobileSwarmStreamEvent(raw)) {
          onEvent(raw)
          return
        }
        // Transport-level stream error or end (no Swarm domain `reason`): switch to fallback polling.
        if (isRecord(raw) && (raw.type === 'error' || raw.type === 'end')) {
          onFallbackPoll()
        }
      }
    )
  } catch {
    onFallbackPoll()
    return () => {}
  }
}

export async function readMobileSwarmRpc(
  client: RpcClient,
  target: SwarmTarget,
  current: SwarmSnapshot | null,
  forceFull: boolean
): Promise<
  | { kind: 'ok'; result: AntigravitySwarmReadResult }
  | { kind: 'unsupported' }
  | { kind: 'error'; reason: string }
> {
  const params =
    !forceFull && current
      ? {
          target,
          etag: current.etag,
          rosterKey: current.rosterKey,
          sinceSeq: current.head,
          knownCount: current.totalMessages,
          tail: MOBILE_SWARM_DEFAULT_TAIL
        }
      : { target, tail: MOBILE_SWARM_DEFAULT_TAIL }
  try {
    const response = await mobileSwarmReadOp.request(client, params, {
      timeoutMs: MOBILE_SWARM_RPC_TIMEOUT_MS,
      budgetSpansConnect: true
    })
    if (!response.ok) {
      return isMobileMethodUnavailableError(response.error.code, response.error.message)
        ? { kind: 'unsupported' }
        : { kind: 'error', reason: response.error.message }
    }
    const result = toReadResult(mobileSwarmReadOp.interpret(response))
    return result
      ? { kind: 'ok', result }
      : { kind: 'error', reason: MOBILE_SWARM_UNAVAILABLE_ERROR }
  } catch {
    return { kind: 'error', reason: MOBILE_SWARM_UNAVAILABLE_ERROR }
  }
}

export async function readMobileEarlierMessagesRpc(
  client: RpcClient,
  target: SwarmTarget,
  snapshot: SwarmSnapshot,
  fromSeq?: number
): Promise<AntigravitySwarmMessagesResult | null> {
  const response = await mobileSwarmMessagesOp.request(
    client,
    {
      target,
      rosterKey: snapshot.rosterKey,
      before: snapshot.messagesOffset,
      beforeSeq: snapshot.messages[0].seq,
      limit: MOBILE_SWARM_PAGE_LIMIT,
      ...(fromSeq !== undefined && fromSeq > 0 ? { fromSeq } : {})
    },
    { timeoutMs: MOBILE_SWARM_RPC_TIMEOUT_MS, budgetSpansConnect: true }
  )
  if (!response.ok) {
    return null
  }
  return toMessagesResult(mobileSwarmMessagesOp.interpret(response))
}

export async function readMobileMemberTranscriptRpc(
  client: RpcClient,
  target: SwarmTarget,
  memberName: string,
  beforeStep?: number
): Promise<AntigravitySwarmMemberTranscriptResult> {
  try {
    const response = await mobileSwarmMemberTranscriptOp.request(
      client,
      {
        target,
        memberName,
        limit: 100,
        ...(beforeStep !== undefined ? { beforeStep } : {})
      },
      { timeoutMs: MOBILE_SWARM_RPC_TIMEOUT_MS, budgetSpansConnect: true }
    )
    if (!response.ok) {
      return { ok: false, error: MOBILE_SWARM_UNAVAILABLE_ERROR }
    }
    return (
      mobileSwarmMemberTranscriptOp.interpret(response) ?? {
        ok: false,
        error: MOBILE_SWARM_UNAVAILABLE_ERROR
      }
    )
  } catch {
    return { ok: false, error: MOBILE_SWARM_UNAVAILABLE_ERROR }
  }
}
