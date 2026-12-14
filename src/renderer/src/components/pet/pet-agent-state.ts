import type { AgentStatusEntry } from '../../../../shared/agent-status/contracts/agent-status-types'
import { isAgentStatusFresh } from '../../../../shared/agent-status/contracts/agent-status-freshness'
import {
  agentAttentionTurnAt,
  isAgentTurnUnacknowledged
} from '@/attention/agent-attention-acknowledgement'

export type PetAgentBaseAnimation = 'idle' | 'running' | 'waiting' | 'review'

export type PetAnimationName = PetAgentBaseAnimation | 'jumping' | 'running-right' | 'running-left'

export type PetDragAnimation = 'running-right' | 'running-left' | null

// Advance horizontal hysteresis only after accepted travel so slow diagonal drags accumulate.
export function nextPetDragAnimation(
  current: PetDragAnimation,
  deltaX: number
): { animation: PetDragAnimation; accepted: boolean } {
  if (deltaX >= 4) {
    return { animation: 'running-right', accepted: true }
  }
  if (deltaX <= -4) {
    return { animation: 'running-left', accepted: true }
  }
  return { animation: current, accepted: false }
}

export type PetAgentBaseAnimationInput = {
  entries: Iterable<AgentStatusEntry>
  acknowledgedAgentsByPaneKey: Record<string, number>
  now: number
  staleAfterMs: number
}

export type PetAnimationInput = PetAgentBaseAnimationInput & {
  dragging: boolean
  dragAnimation: PetDragAnimation
  hovering: boolean
}

export function selectPetAgentBaseAnimation({
  entries,
  acknowledgedAgentsByPaneKey,
  now,
  staleAfterMs
}: PetAgentBaseAnimationInput): PetAgentBaseAnimation {
  let hasWorking = false
  let hasDone = false

  for (const entry of entries) {
    if (!isAgentStatusFresh(entry, now, staleAfterMs)) {
      continue
    }
    if (entry.state === 'blocked' || entry.state === 'waiting') {
      return 'waiting'
    }
    if (entry.state === 'working' && entry.workingMode !== 'monitoring') {
      hasWorking = true
    } else if (
      entry.state === 'done' &&
      // Same unread rule as the dashboard and Dock, so a viewed completion stops the review row.
      isAgentTurnUnacknowledged(
        acknowledgedAgentsByPaneKey[entry.paneKey] ?? 0,
        agentAttentionTurnAt(entry)
      )
    ) {
      hasDone = true
    }
  }

  if (hasWorking) {
    return 'running'
  }
  if (hasDone) {
    return 'review'
  }
  return 'idle'
}

export function resolvePetAnimationName(
  base: PetAgentBaseAnimation,
  {
    dragging,
    dragAnimation,
    hovering
  }: {
    dragging: boolean
    dragAnimation: PetDragAnimation
    hovering: boolean
  }
): PetAnimationName {
  // Horizontal drags run toward the pointer; stationary grabs retain live agent state, and plain hover jumps.
  if (dragging) {
    return dragAnimation ?? base
  }
  if (hovering) {
    return 'jumping'
  }
  return base
}

export function selectPetAnimationName({
  entries,
  acknowledgedAgentsByPaneKey,
  dragging,
  dragAnimation,
  hovering,
  now,
  staleAfterMs
}: PetAnimationInput): PetAnimationName {
  const base = selectPetAgentBaseAnimation({
    entries,
    acknowledgedAgentsByPaneKey,
    now,
    staleAfterMs
  })
  return resolvePetAnimationName(base, { dragging, dragAnimation, hovering })
}

export type PetBaseAnimationStoreSlice = {
  agentStatusByPaneKey: ReadonlyMap<string, AgentStatusEntry>
  acknowledgedAgentsByPaneKey: Record<string, number>
  agentStatusEpoch: number
}

// Narrow scalar selector: avoids array copies and skips re-renders when unrelated panes update.
export function createPetBaseAnimationSelector(
  readEpochNow: (epoch: number) => number,
  staleAfterMs: number
): (state: PetBaseAnimationStoreSlice) => PetAgentBaseAnimation {
  let prevStatuses: ReadonlyMap<string, AgentStatusEntry> | null = null
  let prevAcks: Record<string, number> | null = null
  let prevEpoch = -1
  let cached: PetAgentBaseAnimation = 'idle'

  return (state) => {
    const statusesSame = state.agentStatusByPaneKey === prevStatuses
    const epochSame = state.agentStatusEpoch === prevEpoch
    if (statusesSame && epochSame) {
      if (state.acknowledgedAgentsByPaneKey === prevAcks) {
        return cached
      }
      if (cached === 'waiting' || cached === 'running') {
        prevAcks = state.acknowledgedAgentsByPaneKey
        return cached
      }
    }
    prevStatuses = state.agentStatusByPaneKey
    prevAcks = state.acknowledgedAgentsByPaneKey
    prevEpoch = state.agentStatusEpoch
    cached = selectPetAgentBaseAnimation({
      entries: state.agentStatusByPaneKey.values(),
      acknowledgedAgentsByPaneKey: state.acknowledgedAgentsByPaneKey,
      now: readEpochNow(state.agentStatusEpoch),
      staleAfterMs
    })
    return cached
  }
}
