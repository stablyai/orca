import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type {
  AntigravitySwarmMemberTranscriptResult,
  AntigravitySwarmMessagesResult,
  AntigravitySwarmReadError,
  AntigravitySwarmReadResult,
  AntigravitySwarmStreamEvent,
  SwarmSnapshot,
  SwarmTarget
} from '../../../../../shared/antigravity-swarm/antigravity-swarm-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { hasRuntimeRpcErrorCode } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-error-code'

export const SWARM_DEFAULT_TAIL = 200
export const SWARM_UNAVAILABLE_ERROR: AntigravitySwarmReadError = 'unavailable'
const SWARM_PAGE_LIMIT = 200
const SWARM_RPC_TIMEOUT_MS = 15_000

export async function runWithPendingFlag(
  setPending: (value: boolean) => void,
  task: () => Promise<void>
): Promise<void> {
  setPending(true)
  try {
    await task()
  } catch {
    // Domain errors are recorded by the caller inside task.
  } finally {
    setPending(false)
  }
}

export function isSwarmDismissedError(reason: string): boolean {
  return reason === 'session_not_found' || reason === 'unsupported_location'
}

export function isSwarmMethodNotFound(error: unknown): boolean {
  if (hasRuntimeRpcErrorCode(error, 'method_not_found')) {
    return true
  }
  if (error && typeof error === 'object' && 'code' in error) {
    return error.code === 'method_not_found' || error.code === 'METHOD_NOT_FOUND'
  }
  return false
}

export function swarmTargetKey(
  target: SwarmTarget | null,
  runtimeTarget: RuntimeClientTarget
): string {
  const host = runtimeTarget.kind === 'local' ? 'local' : `env:${runtimeTarget.environmentId}`
  if (!target) {
    return `${host}:none`
  }
  return target.kind === 'session'
    ? `${host}:session:${target.sessionId}`
    : `${host}:terminal:${target.paneKey}:${target.conversationId ?? ''}`
}

export function isSwarmStreamEvent(value: unknown): value is AntigravitySwarmStreamEvent {
  if (!value || typeof value !== 'object' || !('type' in value)) {
    return false
  }
  return (
    value.type === 'snapshot' ||
    value.type === 'delta' ||
    value.type === 'none' ||
    value.type === 'error'
  )
}

export function readSwarmRpc(
  runtimeTarget: RuntimeClientTarget,
  target: SwarmTarget,
  current: SwarmSnapshot | null,
  forceFull: boolean
): Promise<AntigravitySwarmReadResult> {
  const params =
    !forceFull && current
      ? {
          target,
          etag: current.etag,
          rosterKey: current.rosterKey,
          sinceSeq: current.head,
          knownCount: current.totalMessages,
          tail: SWARM_DEFAULT_TAIL
        }
      : { target, tail: SWARM_DEFAULT_TAIL }
  return callRuntimeRpc<AntigravitySwarmReadResult>(
    runtimeTarget,
    'antigravitySwarm.read',
    params,
    {
      timeoutMs: SWARM_RPC_TIMEOUT_MS,
      background: !forceFull
    }
  )
}

export function readEarlierSwarmMessagesRpc(
  runtimeTarget: RuntimeClientTarget,
  target: SwarmTarget,
  snapshot: SwarmSnapshot,
  fromSeq?: number
): Promise<AntigravitySwarmMessagesResult> {
  return callRuntimeRpc<AntigravitySwarmMessagesResult>(
    runtimeTarget,
    'antigravitySwarm.messages',
    {
      target,
      rosterKey: snapshot.rosterKey,
      before: snapshot.messagesOffset,
      beforeSeq: snapshot.messages[0].seq,
      limit: SWARM_PAGE_LIMIT,
      ...(fromSeq !== undefined && fromSeq > 0 ? { fromSeq } : {})
    },
    { timeoutMs: SWARM_RPC_TIMEOUT_MS }
  )
}

export async function readSwarmMemberTranscriptRpc(
  runtimeTarget: RuntimeClientTarget,
  target: SwarmTarget,
  memberName: string,
  beforeStep?: number
): Promise<AntigravitySwarmMemberTranscriptResult> {
  try {
    return await callRuntimeRpc<AntigravitySwarmMemberTranscriptResult>(
      runtimeTarget,
      'antigravitySwarm.memberTranscript',
      {
        target,
        memberName,
        limit: 120,
        ...(beforeStep !== undefined ? { beforeStep } : {})
      },
      { timeoutMs: SWARM_RPC_TIMEOUT_MS }
    )
  } catch {
    return { ok: false, error: SWARM_UNAVAILABLE_ERROR }
  }
}
