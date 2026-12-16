import { trimStructuredAgentSessionHistory } from '../../../../../../../shared/agent-session/view/live-read/structured-agent-session-history-retention'
import type { StructuredAgentSessionState } from '../../../../../../../shared/agent-session/view/live-read/structured-agent-session-reducer'
import type { StructuredAgentSessionReadSnapshot } from './structured-agent-session-read-owner-contract'

export const MAX_WARM_SNAPSHOT_ENTRY_BYTES = 512 * 1024
const WARM_SNAPSHOT_OWN_ITEM_STEPS = [40, 20, 10, 4, 1] as const

/** Charge the entire retained graph, including nested tool data and roster keys. */
export function estimateWarmReadSnapshotBytes(
  snapshot: StructuredAgentSessionReadSnapshot
): number {
  const seen = new WeakSet<object>()
  const pending: unknown[] = [snapshot]
  let bytes = 0
  while (pending.length > 0) {
    const value = pending.pop()
    bytes += 8
    if (typeof value === 'string') {
      bytes += value.length * 2 + 16
    } else if (value !== null && typeof value === 'object' && !seen.has(value)) {
      seen.add(value)
      bytes += 48
      if (ArrayBuffer.isView(value)) {
        pending.push(value.buffer)
      } else if (value instanceof ArrayBuffer) {
        bytes += value.byteLength
      } else if (value instanceof Map) {
        for (const [key, entry] of value) {
          bytes += 16
          pending.push(key, entry)
        }
      } else if (Array.isArray(value) || value instanceof Set) {
        for (const entry of value) {
          pending.push(entry)
        }
      } else {
        for (const [key, entry] of Object.entries(value)) {
          bytes += key.length * 2
          pending.push(entry)
        }
      }
    }
  }
  return bytes
}

function warmTranscript(state: StructuredAgentSessionState): StructuredAgentSessionState {
  return {
    epoch: state.epoch,
    cursor: state.cursor,
    fence: state.fence,
    items: state.items,
    submissions: state.submissions,
    retainedOwnItemLimit: state.retainedOwnItemLimit,
    retainedItemCap: state.retainedItemCap,
    hasOlder: state.hasOlder,
    status: 'ready',
    hostClock: state.hostClock,
    latestTurn: state.latestTurn,
    actionablePromptIds: state.actionablePromptIds,
    working: state.working,
    unloadedTurnRevisions: state.unloadedTurnRevisions
  }
}

export function buildCompactWarmReadSnapshot(
  current: StructuredAgentSessionReadSnapshot,
  maxBytes = MAX_WARM_SNAPSHOT_ENTRY_BYTES
): StructuredAgentSessionReadSnapshot | null {
  if (current.state.epoch === null || current.state.cursor === null) {
    return null
  }
  for (const ownLimit of WARM_SNAPSHOT_OWN_ITEM_STEPS) {
    const trimmed = trimStructuredAgentSessionHistory(current.state, ownLimit)
    const candidate: StructuredAgentSessionReadSnapshot = {
      state: warmTranscript(trimmed),
      loadingOlder: false,
      olderHistoryGeneration: current.olderHistoryGeneration,
      initialHistoryAutoLoad: current.initialHistoryAutoLoad,
      current: false
    }
    if (trimmed.subagentRoster || current.providerSession) {
      const withMetadata = {
        ...candidate,
        state: { ...candidate.state, subagentRoster: trimmed.subagentRoster },
        providerSession: current.providerSession
      }
      if (estimateWarmReadSnapshotBytes(withMetadata) <= maxBytes) {
        return withMetadata
      }
    }
    if (estimateWarmReadSnapshotBytes(candidate) <= maxBytes) {
      return candidate
    }
  }
  // A cursor without its tail would skip hydration and leave no oldest row to page from.
  return null
}
