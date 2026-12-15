import { trimStructuredAgentSessionHistory } from '../../../../../../../shared/agent-session/view/live-read/structured-agent-session-history-retention'
import type { StructuredAgentSessionReadSnapshot } from './structured-agent-session-read-owner-contract'

export const MAX_WARM_SNAPSHOT_ENTRY_BYTES = 512 * 1024
const WARM_SNAPSHOT_OWN_ITEM_STEPS = [40, 20, 10, 4, 1] as const

function estimateValueBytes(value: unknown, depth = 0): number {
  if (value === null || value === undefined || depth > 8) {
    return 8
  }
  if (typeof value === 'string') {
    return value.length * 2 + 16
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return 8
  }
  if (Array.isArray(value)) {
    let bytes = 32
    for (let i = 0; i < value.length; i += 1) {
      bytes += estimateValueBytes(value[i], depth + 1)
    }
    return bytes
  }
  if (typeof value === 'object') {
    let bytes = 48
    for (const [k, v] of Object.entries(value)) {
      bytes += k.length * 2 + estimateValueBytes(v, depth + 1)
    }
    return bytes
  }
  return 16
}

export function estimateWarmReadSnapshotBytes(
  snapshot: StructuredAgentSessionReadSnapshot
): number {
  return (
    estimateValueBytes(snapshot.state.items) +
    estimateValueBytes(snapshot.state.submissions) +
    estimateValueBytes(snapshot.providerSession) +
    256
  )
}

export function buildCompactWarmReadSnapshot(
  current: StructuredAgentSessionReadSnapshot
): StructuredAgentSessionReadSnapshot | null {
  if (current.state.epoch === null || current.state.cursor === null) {
    return null
  }
  for (const ownLimit of WARM_SNAPSHOT_OWN_ITEM_STEPS) {
    const state = trimStructuredAgentSessionHistory(current.state, ownLimit)
    const candidate: StructuredAgentSessionReadSnapshot = {
      state,
      loadingOlder: false,
      olderHistoryGeneration: current.olderHistoryGeneration,
      initialHistoryAutoLoad: current.initialHistoryAutoLoad,
      ...(current.providerSession !== undefined
        ? { providerSession: current.providerSession }
        : {}),
      current: false
    }
    if (estimateWarmReadSnapshotBytes(candidate) <= MAX_WARM_SNAPSHOT_ENTRY_BYTES) {
      return candidate
    }
  }
  return null
}
