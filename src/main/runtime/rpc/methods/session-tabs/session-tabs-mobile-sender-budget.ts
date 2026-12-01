import {
  JsonStringifyByteLimitError,
  stringifyJsonWithinByteLimit
} from '../../../../../shared/json-stream/node-bounded-json-stringify'
import { MOBILE_BRIDGE_MAX_FRAME_BYTES } from '../../../../../shared/mobile-bridge/mobile-bridge-frame-bytes'
import type { AgentSenderPublication } from '../../../../../shared/orchestration/mailbox/agent-sender-associations'
import { remoteRpcContentBudget } from '../../../../../shared/remote-runtime/rpc/remote-rpc-content-budget'

// Reserve headroom above the ~87-byte mobile bridge {v,type,id,seq,payload} event envelope.
const MOBILE_BRIDGE_EVENT_ENVELOPE_RESERVE_BYTES = 4 * 1024

export const MOBILE_SESSION_TABS_STREAM_FRAME_BUDGET_BYTES =
  MOBILE_BRIDGE_MAX_FRAME_BYTES - MOBILE_BRIDGE_EVENT_ENVELOPE_RESERVE_BYTES

export const SENDER_ASSOCIATIONS_FIELD_OVERHEAD_BYTES = Buffer.byteLength(
  ',"agentSenderAssociations":',
  'utf8'
)

type SenderCarrier = {
  agentSenderAssociations?: AgentSenderPublication
}

export function measureJsonWithinByteLimit(value: unknown, maxBytes: number): number | null {
  if (maxBytes < 0) {
    return null
  }
  try {
    return stringifyJsonWithinByteLimit(value, maxBytes).byteLength
  } catch (error) {
    if (error instanceof JsonStringifyByteLimitError) {
      return null
    }
    throw error
  }
}

export function stripAgentSenderAssociations<T extends SenderCarrier>(frame: T): T {
  if (frame.agentSenderAssociations === undefined) {
    return frame
  }
  const { agentSenderAssociations: _omitted, ...withoutSenders } = frame
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the optional agentSenderAssociations field is omitted.
  return withoutSenders as T
}

/** Drop sender metadata on mobile replies only when keeping it would exceed the single-frame RPC budget. */
export function budgetMobileSessionTabsReply<T extends SenderCarrier>(
  result: T,
  clientKind: 'mobile' | 'runtime' | undefined,
  requestId?: string
): T {
  if (clientKind !== 'mobile' || result.agentSenderAssociations === undefined) {
    return result
  }
  const maxBytes = remoteRpcContentBudget(requestId ?? '')
  return measureJsonWithinByteLimit(result, maxBytes) !== null
    ? result
    : stripAgentSenderAssociations(result)
}

export function budgetMobileSessionTabsInventoryReply<
  TSnapshot extends SenderCarrier,
  TInventory extends { snapshots: TSnapshot[] }
>(
  result: TInventory,
  clientKind: 'mobile' | 'runtime' | undefined,
  requestId?: string
): TInventory {
  if (
    clientKind !== 'mobile' ||
    !result.snapshots.some((snapshot) => snapshot.agentSenderAssociations !== undefined)
  ) {
    return result
  }
  const maxBytes = remoteRpcContentBudget(requestId ?? '')
  if (measureJsonWithinByteLimit(result, maxBytes) !== null) {
    return result
  }
  return {
    ...result,
    snapshots: result.snapshots.map(stripAgentSenderAssociations)
  }
}
