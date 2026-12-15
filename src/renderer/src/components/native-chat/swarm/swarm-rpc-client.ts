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
import { applySwarmDelta, prependEarlierMessages } from './swarm-board-model'

export const SWARM_DEFAULT_TAIL = 200
export const SWARM_UNAVAILABLE_ERROR: AntigravitySwarmReadError = 'unavailable'
const SWARM_PAGE_LIMIT = 200
const SWARM_RPC_TIMEOUT_MS = 15_000

export async function runWithPendingFlag(
  setPending: (value: boolean) => void,
  task: () => Promise<void>,
  shouldClear: () => boolean = () => true
): Promise<void> {
  setPending(true)
  try {
    await task()
  } catch {
    // Domain errors are recorded by the caller inside task.
  } finally {
    if (shouldClear()) {
      setPending(false)
    }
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

export async function loadEarlierSwarmMessagesPages(args: {
  runtimeTarget: RuntimeClientTarget
  target: SwarmTarget
  fromSeq?: number
  isCurrent: () => boolean
  getSnapshot: () => SwarmSnapshot | null
  commitSnapshot: (next: SwarmSnapshot) => void
  onStale: () => Promise<void>
}): Promise<void> {
  let cursor = args.getSnapshot()
  while (args.isCurrent() && cursor && cursor.messagesOffset > 0 && cursor.messages.length > 0) {
    const result = await readEarlierSwarmMessagesRpc(
      args.runtimeTarget,
      args.target,
      cursor,
      args.fromSeq
    )
    if (!args.isCurrent() || !result.ok) {
      return
    }
    if (result.stale) {
      await args.onStale()
      return
    }
    if (result.notFound) {
      return
    }
    const latest = args.getSnapshot()
    if (!latest || latest.rosterKey !== result.rosterKey) {
      return
    }
    const next = prependEarlierMessages(latest, result)
    args.commitSnapshot(next)
    if (
      args.fromSeq === undefined ||
      next.messagesOffset >= latest.messagesOffset ||
      next.messagesOffset <= 0 ||
      (next.messages[0]?.seq ?? 0) <= args.fromSeq
    ) {
      return
    }
    cursor = next
  }
}

export function applySwarmReadOutcome(
  result: AntigravitySwarmReadResult,
  current: SwarmSnapshot | null,
  commitSnapshot: (next: SwarmSnapshot | null) => void,
  setError: (error: string | null) => void
): void {
  if (!result.ok) {
    if (isSwarmDismissedError(result.error)) {
      commitSnapshot(null)
      setError(null)
    } else {
      setError(result.error)
    }
    return
  }
  setError(null)
  if (result.status === 'none') {
    commitSnapshot(null)
  } else if (result.status === 'snapshot' && result.snapshot) {
    commitSnapshot(result.snapshot)
  } else if (result.status === 'delta' && result.delta) {
    if (current && current.rosterKey === result.delta.rosterKey) {
      commitSnapshot(applySwarmDelta(current, result.delta))
    }
  }
}

export function isSwarmStreamEnd(value: unknown): boolean {
  return value !== null && typeof value === 'object' && 'type' in value && value.type === 'end'
}

export function applySwarmReadError(
  err: unknown,
  onUnsupported: () => void,
  commitSnapshot: (next: SwarmSnapshot | null) => void,
  setError: (error: string | null) => void
): void {
  if (isSwarmMethodNotFound(err)) {
    onUnsupported()
    commitSnapshot(null)
    setError(null)
    return
  }
  setError(err instanceof Error ? err.message : SWARM_UNAVAILABLE_ERROR)
}

export function applySwarmStreamEvent(
  event: AntigravitySwarmStreamEvent,
  current: SwarmSnapshot | null,
  commitSnapshot: (next: SwarmSnapshot | null) => void,
  setError: (error: string | null) => void,
  requestFullRead: () => void
): void {
  if (event.type === 'none') {
    commitSnapshot(null)
    setError(null)
  } else if (event.type === 'snapshot') {
    commitSnapshot(event.snapshot)
    setError(null)
  } else if (event.type === 'delta') {
    if (current && current.rosterKey === event.rosterKey) {
      commitSnapshot(applySwarmDelta(current, event.delta))
    } else {
      requestFullRead()
    }
    setError(null)
  } else if (isSwarmDismissedError(event.reason)) {
    commitSnapshot(null)
    setError(null)
  } else {
    setError(event.reason)
  }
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
