import { readFirstString } from '../../interactive-tool'
import type { AntigravityChildWork, AntigravitySwarmWaitTurnState } from '../../listener-event'

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function canonicalizeArgs(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalizeArgs)
  }
  if (isPlainRecord(value)) {
    const sorted: Record<string, unknown> = {}
    for (const key of Object.keys(value).sort()) {
      sorted[key] = canonicalizeArgs(value[key])
    }
    return sorted
  }
  return value
}

function readAntigravitySwarmWaitCallKey(hookPayload: Record<string, unknown>): string {
  const toolCall = isPlainRecord(hookPayload.toolCall) ? hookPayload.toolCall : undefined
  const callId = toolCall
    ? readFirstString(toolCall, ['id', 'toolCallId', 'tool_call_id'])
    : undefined
  if (callId) {
    return `id:${callId}`
  }
  if (typeof hookPayload.stepIdx === 'number') {
    return `step:${hookPayload.stepIdx}`
  }
  if (toolCall?.args !== undefined) {
    try {
      return `args:${JSON.stringify(canonicalizeArgs(toolCall.args))}`
    } catch {
      // Fall back to default bucket if args cannot be serialized.
    }
  }
  return 'default'
}

function incrementCount(map: Map<string, number>, key: string): void {
  map.set(key, (map.get(key) ?? 0) + 1)
}

function consumeCount(map: Map<string, number> | undefined, key: string): boolean {
  if (!map || map.size === 0) {
    return false
  }
  const matchedKey = map.has(key)
    ? key
    : key !== 'default' && map.has('default')
      ? 'default'
      : key === 'default'
        ? map.keys().next().value
        : undefined
  if (matchedKey === undefined) {
    return false
  }
  const count = map.get(matchedKey) ?? 0
  if (count <= 1) {
    map.delete(matchedKey)
  } else {
    map.set(matchedKey, count - 1)
  }
  return true
}

function updateSwarmWaitParked(turnState: AntigravitySwarmWaitTurnState): void {
  turnState.parked =
    (turnState.succeededKeys?.size ?? 0) > 0 || (turnState.unmatchedPre?.size ?? 0) > 0
}

/** Pair PreToolUse and PostToolUse for swarm_wait so out-of-order failures neither re-park nor clear a successful retry. */
export function recordAntigravitySwarmWaitToolEvent(
  turnState: AntigravitySwarmWaitTurnState,
  eventName: unknown,
  hookPayload: Record<string, unknown>
): void {
  const key = readAntigravitySwarmWaitCallKey(hookPayload)
  if (eventName === 'PreToolUse') {
    if (consumeCount(turnState.unmatchedFailedPost, key)) {
      updateSwarmWaitParked(turnState)
      return
    }
    if (!turnState.succeededKeys?.has(key)) {
      incrementCount((turnState.unmatchedPre ??= new Map()), key)
    }
    updateSwarmWaitParked(turnState)
    return
  }
  if (eventName === 'PostToolUse') {
    if (readFirstString(hookPayload, ['error'])) {
      // A failed or invalid swarm_wait clears only its own call; a separate successful/active retry keeps the park.
      if (!consumeCount(turnState.unmatchedPre, key)) {
        incrementCount((turnState.unmatchedFailedPost ??= new Map()), key)
      }
      updateSwarmWaitParked(turnState)
      return
    }
    consumeCount(turnState.unmatchedPre, key)
    ;(turnState.succeededKeys ??= new Set()).add(key)
    updateSwarmWaitParked(turnState)
  }
}

export function antigravityChildSwarmWait(
  work: AntigravityChildWork,
  conversationId: string
): AntigravitySwarmWaitTurnState {
  const children = (work.swarmWaitChildren ??= new Map())
  let turnState = children.get(conversationId)
  if (!turnState) {
    turnState = { parked: false }
    children.set(conversationId, turnState)
  }
  return turnState
}
