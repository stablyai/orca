import { normalizeTurnCompletedAtField } from '../../../../../shared/agent-status/contracts/agent-status-field-normalization'
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import type { HostSessionMirrorPatchFrame } from '../hydration/mirror-settle'
import { attentionStamp, ATTENTION_HOLD_MS } from './wake-attention-edge'

type HostClock = {
  generation: number
  revision: number | undefined
  latest: number
  independent: number
  observedAt: number
}

const clocks = new Map<string, HostClock>()

export function clearAttentionHostClocks(): void {
  clocks.clear()
}

// A quiet pane can veto an older edge, but cannot date its own transition.
export function observeAttentionHostClock(frame: HostSessionMirrorPatchFrame): void {
  const {
    environmentId,
    source,
    expectedEnvironmentConnectionGeneration: generation,
    expectedEnvironmentPairingRevision: revision
  } = frame
  if (!frame.decision.apply || !source || generation === undefined) {
    return
  }
  let clock = clocks.get(environmentId)
  if (!clock || clock.generation !== generation || clock.revision !== revision) {
    clock = { generation, revision, latest: -Infinity, independent: -Infinity, observedAt: 0 }
    clocks.set(environmentId, clock)
  }
  let independent = source.tabListChangedAt ?? -Infinity
  for (const tab of source.tabs) {
    if (tab.type !== 'terminal' || !tab.agentStatus || tab.agentStatus.restoredUnconfirmed) {
      continue
    }
    const row = tab.agentStatus
    const observed = Math.max(
      row.updatedAt,
      row.stateStartedAt,
      row.evidenceObservedAt ?? -Infinity,
      row.turnEndedAt ?? -Infinity
    )
    clock.latest = Math.max(
      clock.latest,
      observed,
      normalizeTurnCompletedAtField(tab.turnCompletedAt, row.state) ?? -Infinity
    )
    if (attentionStamp(row) === undefined) {
      independent = Math.max(independent, observed)
    }
  }
  if (independent > clock.independent) {
    clock.independent = independent
    clock.observedAt = performance.now()
    clock.latest = Math.max(clock.latest, independent)
  }
}

// A legacy timestamp can veto a completion, but cannot identify an edge for a wake.
export function isStaleMirrorCompletion(
  environmentId: string,
  row: AgentStatusEntry,
  turnCompletedAt?: number
): boolean {
  const at =
    turnCompletedAt ?? (row.state === 'done' ? (row.turnEndedAt ?? row.stateStartedAt) : undefined)
  const clock = clocks.get(environmentId)
  return at !== undefined && !!clock && clock.latest - at >= ATTENTION_HOLD_MS
}

export function isFreshHostAttention(
  environmentId: string,
  row: AgentStatusEntry,
  knownTransition = false
): boolean {
  const at = attentionStamp(row)
  const clock = clocks.get(environmentId)
  if (at === undefined || !clock || clock.latest - at >= ATTENTION_HOLD_MS) {
    return false
  }
  return (
    // A known transition can establish freshness across clock skew, but never override a newer peer.
    knownTransition ||
    Math.abs(Date.now() - at) < ATTENTION_HOLD_MS ||
    (performance.now() - clock.observedAt < ATTENTION_HOLD_MS &&
      Math.abs(clock.independent - at) < ATTENTION_HOLD_MS)
  )
}
