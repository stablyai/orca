import { trimStructuredAgentSessionHistory } from '../../../../../../../shared/agent-session/view/live-read/structured-agent-session-history-retention'
import type { StructuredAgentSessionState } from '../../../../../../../shared/agent-session/view/live-read/structured-agent-session-reducer'
import { runningStructuredAgentSessionTurnId } from '../../../../../../../shared/agent-session/view/structured-agent-session-live-turn'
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
    status: state.status,
    hostClock: state.hostClock,
    subagentRoster: state.subagentRoster,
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
  const { state, providerSession } = current
  if (
    state.status !== 'ready' ||
    state.error !== undefined ||
    state.readRefusal !== undefined ||
    state.epoch === null ||
    state.cursor === null
  ) {
    return null
  }
  const runningTurn = runningStructuredAgentSessionTurnId(state)
  let withoutProvider: StructuredAgentSessionReadSnapshot | null = null
  for (const ownLimit of WARM_SNAPSHOT_OWN_ITEM_STEPS) {
    const trimmed = trimStructuredAgentSessionHistory(state, ownLimit)
    // Cursor resume skips hydration, so older hosts need the running turn row in the tail.
    if (runningTurn !== null && runningStructuredAgentSessionTurnId(trimmed) !== runningTurn) {
      break
    }
    const candidate: StructuredAgentSessionReadSnapshot = {
      state: warmTranscript(trimmed),
      loadingOlder: false,
      olderHistoryGeneration: current.olderHistoryGeneration,
      initialHistoryAutoLoad: current.initialHistoryAutoLoad,
      current: false
    }
    const complete = providerSession ? { ...candidate, providerSession } : candidate
    if (estimateWarmReadSnapshotBytes(complete) <= maxBytes) {
      return complete
    }
    if (
      providerSession &&
      !withoutProvider &&
      estimateWarmReadSnapshotBytes(candidate) <= maxBytes
    ) {
      withoutProvider = candidate
    }
  }
  // Without the roster, a resumed subagent view cannot find its off-page spawn.
  return withoutProvider
}
