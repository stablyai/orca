import {
  JsonStringifyByteLimitError,
  stringifyJsonWithinByteLimit
} from '../../../../../shared/json-stream/node-bounded-json-stringify'
import {
  MOBILE_BRIDGE_MAX_FRAME_BYTES,
  MOBILE_BRIDGE_MAX_REPLY_BYTES
} from '../../../../../shared/mobile-bridge/mobile-bridge-frame-bytes'
import type {
  AgentSenderPublication,
  AgentSenderRevision
} from '../../../../../shared/orchestration/mailbox/agent-sender-associations'
import type { RuntimeCapability } from '../../../../../shared/remote-runtime/protocol/protocol-version'
import { REMOTE_RUNTIME_MAX_OUTBOUND_JSON_BYTES } from '../../../../../shared/remote-runtime/remote-runtime-memory-limits'
import {
  REMOTE_RPC_MAX_CONTENT_BYTES,
  remoteRpcContentBudget
} from '../../../../../shared/remote-runtime/rpc/remote-rpc-content-budget'
import {
  RUNTIME_RPC_MAX_STAGED_REPLY_BYTES,
  RUNTIME_RPC_STAGED_REPLY_CLIENT_CAPABILITY
} from '../../../../../shared/remote-runtime/rpc/runtime-rpc-staged-reply'

// Reserve headroom above the ~87-byte mobile bridge {v,type,id,seq,payload} event envelope.
const MOBILE_BRIDGE_EVENT_ENVELOPE_RESERVE_BYTES = 4 * 1024
const REPLY_ENVELOPE_RESERVE_BYTES =
  REMOTE_RUNTIME_MAX_OUTBOUND_JSON_BYTES - REMOTE_RPC_MAX_CONTENT_BYTES

export const MOBILE_SESSION_TABS_STREAM_FRAME_BUDGET_BYTES =
  MOBILE_BRIDGE_MAX_FRAME_BYTES - MOBILE_BRIDGE_EVENT_ENVELOPE_RESERVE_BYTES

export const SENDER_ASSOCIATIONS_FIELD_OVERHEAD_BYTES = Buffer.byteLength(
  ',"agentSenderAssociations":',
  'utf8'
)

export const SENDER_ASSOCIATIONS_OMITTED_FIELD_OVERHEAD_BYTES = Buffer.byteLength(
  ',"agentSenderAssociationsOmitted":',
  'utf8'
)

type SenderCarrier = {
  agentSenderAssociations?: AgentSenderPublication
  agentSenderAssociationsOmitted?: AgentSenderRevision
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

/** Strip sender associations and stamp the omitted revision when the marker fits `maxBytes`. */
export function omitAgentSenderAssociations<T extends SenderCarrier>(
  frame: T,
  revision: AgentSenderRevision | undefined,
  maxBytes?: number
): T {
  const stripped = stripAgentSenderAssociations(frame)
  if (!revision) {
    return stripped
  }
  const marked = { ...stripped, agentSenderAssociationsOmitted: revision }
  if (maxBytes !== undefined && measureJsonWithinByteLimit(marked, maxBytes) === null) {
    return stripped
  }
  return marked
}

/** Keep the sender scopes that fit `maxBytes` and mark dropped scopes with their omitted revision when space allows. */
export function budgetSenderSnapshots<
  TSnapshot extends SenderCarrier,
  TEnvelope extends { snapshots: TSnapshot[] }
>(envelope: TEnvelope, maxBytes: number, onKept?: (snapshot: TSnapshot) => void): TEnvelope {
  if (measureJsonWithinByteLimit(envelope, maxBytes) !== null) {
    if (onKept) {
      envelope.snapshots.forEach(onKept)
    }
    return envelope
  }
  const bare = envelope.snapshots.map(stripAgentSenderAssociations)
  const bareBytes = measureJsonWithinByteLimit({ ...envelope, snapshots: bare }, maxBytes)
  if (bareBytes === null) {
    return { ...envelope, snapshots: bare }
  }
  const markerCosts = envelope.snapshots.map((snapshot) => {
    const revision = snapshot.agentSenderAssociations?.revision
    if (!revision) {
      return 0
    }
    const revisionBytes = measureJsonWithinByteLimit(revision, maxBytes)
    return revisionBytes === null
      ? 0
      : SENDER_ASSOCIATIONS_OMITTED_FIELD_OVERHEAD_BYTES + revisionBytes
  })
  const totalMarkerCost = markerCosts.reduce((sum, cost) => sum + cost, 0)
  // Reserve omission-marker bytes up front when bare + all markers fit so keeping one scope never starves a dropped scope's marker.
  const reserveMarkers = bareBytes + totalMarkerCost <= maxBytes
  let remaining = reserveMarkers ? maxBytes - bareBytes - totalMarkerCost : maxBytes - bareBytes
  return {
    ...envelope,
    snapshots: envelope.snapshots.map((snapshot, index) => {
      const publication = snapshot.agentSenderAssociations
      if (!publication) {
        return snapshot
      }
      const markerCost = markerCosts[index] ?? 0
      const senderAllowance =
        remaining + (reserveMarkers ? markerCost : 0) - SENDER_ASSOCIATIONS_FIELD_OVERHEAD_BYTES
      const senderBytes = measureJsonWithinByteLimit(publication, senderAllowance)
      if (senderBytes !== null) {
        remaining -=
          senderBytes + SENDER_ASSOCIATIONS_FIELD_OVERHEAD_BYTES - (reserveMarkers ? markerCost : 0)
        onKept?.(snapshot)
        return snapshot
      }
      const revision = publication.revision
      if (revision && markerCost > 0) {
        if (reserveMarkers) {
          return { ...bare[index], agentSenderAssociationsOmitted: revision }
        }
        if (markerCost <= remaining) {
          remaining -= markerCost
          return { ...bare[index], agentSenderAssociationsOmitted: revision }
        }
      }
      return bare[index]
    })
  }
}

/** Effective mobile reply byte budget: direct negotiated staging up to the mobile bridge cap, else single-frame 4 MiB. */
export function mobileSessionTabsReplyBudget(
  requestId = '',
  clientCapabilities?: readonly RuntimeCapability[],
  pairedDeviceParentId?: string
): number {
  if (
    pairedDeviceParentId !== undefined ||
    !clientCapabilities?.includes(RUNTIME_RPC_STAGED_REPLY_CLIENT_CAPABILITY)
  ) {
    return remoteRpcContentBudget(requestId)
  }
  const stagedCeiling = Math.min(RUNTIME_RPC_MAX_STAGED_REPLY_BYTES, MOBILE_BRIDGE_MAX_REPLY_BYTES)
  const requestIdBytes = Buffer.byteLength(JSON.stringify(requestId), 'utf8')
  return Math.max(0, stagedCeiling - REPLY_ENVELOPE_RESERVE_BYTES - requestIdBytes)
}

/** Drop sender metadata on mobile replies only when keeping it would exceed the negotiated transport budget. */
export function budgetMobileSessionTabsReply<T extends SenderCarrier>(
  result: T,
  clientKind: 'mobile' | 'runtime' | undefined,
  requestId?: string,
  clientCapabilities?: readonly RuntimeCapability[],
  pairedDeviceParentId?: string
): T {
  if (clientKind !== 'mobile' || result.agentSenderAssociations === undefined) {
    return result
  }
  const maxBytes = mobileSessionTabsReplyBudget(requestId, clientCapabilities, pairedDeviceParentId)
  return measureJsonWithinByteLimit(result, maxBytes) !== null
    ? result
    : omitAgentSenderAssociations(result, result.agentSenderAssociations.revision, maxBytes)
}

export function budgetMobileSessionTabsInventoryReply<
  TSnapshot extends SenderCarrier,
  TInventory extends { snapshots: TSnapshot[] }
>(
  result: TInventory,
  clientKind: 'mobile' | 'runtime' | undefined,
  requestId?: string,
  clientCapabilities?: readonly RuntimeCapability[],
  pairedDeviceParentId?: string
): TInventory {
  if (
    clientKind !== 'mobile' ||
    !result.snapshots.some((snapshot) => snapshot.agentSenderAssociations !== undefined)
  ) {
    return result
  }
  const maxBytes = mobileSessionTabsReplyBudget(requestId, clientCapabilities, pairedDeviceParentId)
  return budgetSenderSnapshots(result, maxBytes)
}
