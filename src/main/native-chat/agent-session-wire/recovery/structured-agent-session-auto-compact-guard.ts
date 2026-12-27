// Stops automatic compaction from looping when compacting can't bring a chat under its threshold.

import type { NativeChatAutoCompactReading } from '#shared/native-chat/settings/native-chat-auto-compact'

/** Loop-guard tuning. */
export const AUTO_COMPACT_GUARD = {
  // A real summary lands far below 80% of the old context; missing that bar means fixed
  // overhead (system prompt, tool definitions) dominates and compacting again won't help.
  minShrinkRatio: 0.8,
  // Only bites when compactions are never measured; three covers a late reading without
  // paying for many summaries.
  maxConsecutive: 3,
  // Regrowing past the threshold within five minutes takes unusually heavy reads, and a skip
  // costs only a delay until the next turn.
  cooldownMs: 5 * 60_000
} as const

export type AutoCompactPauseReason = 'no-shrink' | 'too-many'

type SessionGuard = {
  key: string
  /** The reading our last compaction started from, until a fresh reading measures the result. */
  before?: NativeChatAutoCompactReading
  streak: number
  /** When our last compaction was sent; readings captured before it are stale. */
  lastSentAt?: number
  paused?: { reason: AutoCompactPauseReason; floor: number }
}

export type AutoCompactDecision =
  | { kind: 'compact' }
  | { kind: 'skip' }
  | { kind: 'pause'; reason: AutoCompactPauseReason }

/** Per-session state; `key` folds in the conversation and the policy, so a change to either resets it. */
export function createAutoCompactGuard(now: () => number) {
  const sessions = new Map<string, SessionGuard>()
  const sync = (sessionId: string, key: string): SessionGuard => {
    const current = sessions.get(sessionId)
    if (current?.key === key) {
      return current
    }
    const fresh: SessionGuard = { key, streak: 0 }
    sessions.set(sessionId, fresh)
    return fresh
  }

  // The first reading after a send measures it. It may include the next turn's growth, so only a
  // context that kept most of its size counts as a failure; still being over the threshold doesn't.
  const measure = (state: SessionGuard, reading: NativeChatAutoCompactReading) => {
    const before = state.before
    if (!before) {
      return null
    }
    state.before = undefined
    return before.unit === reading.unit &&
      reading.used > before.used * AUTO_COMPACT_GUARD.minShrinkRatio
      ? ('no-shrink' as const)
      : null
  }
  const coolingDown = (state: SessionGuard) =>
    state.lastSentAt !== undefined && now() - state.lastSentAt < AUTO_COMPACT_GUARD.cooldownMs

  return {
    /** Judges one settled reading; `reading` null means nothing is known, so nothing is done. */
    decide(
      sessionId: string,
      key: string,
      reading: NativeChatAutoCompactReading | null
    ): AutoCompactDecision {
      const state = sync(sessionId, key)
      // A reading from before our last send says nothing about the chat now.
      if (!reading || (state.lastSentAt !== undefined && reading.capturedAt <= state.lastSentAt)) {
        return { kind: 'skip' }
      }
      const failed = measure(state, reading)
      if (failed) {
        state.paused = { reason: failed, floor: reading.used }
        return { kind: 'pause', reason: failed }
      }
      if (state.paused) {
        // Recovers only when context falls below where the pause left it, by some other means.
        if (reading.used >= reading.threshold || reading.used >= state.paused.floor) {
          return { kind: 'skip' }
        }
        state.paused = undefined
      }
      if (reading.used < reading.threshold) {
        state.streak = 0
        return { kind: 'skip' }
      }
      if (state.streak >= AUTO_COMPACT_GUARD.maxConsecutive) {
        state.paused = { reason: 'too-many', floor: reading.used }
        return { kind: 'pause', reason: 'too-many' }
      }
      return coolingDown(state) ? { kind: 'skip' } : { kind: 'compact' }
    },
    /** Whether the idle-cache compaction must hold off. */
    holdsOff: (sessionId: string, key: string) => {
      const state = sync(sessionId, key)
      return state.paused !== undefined || coolingDown(state)
    },
    /**
     * Call once the host accepted the send, with the time it was sent. An unconfirmed handover
     * only starts the cooldown: measuring a compaction that never ran would pause the chat.
     */
    sent(
      sessionId: string,
      key: string,
      sentAt: number,
      handover: 'started' | 'unknown',
      reading?: NativeChatAutoCompactReading
    ) {
      const state = sync(sessionId, key)
      state.lastSentAt = sentAt
      if (reading && handover === 'started') {
        state.streak += 1
        state.before = reading
      }
    },
    /** The person compacted this chat themselves: start the guard over. */
    manualCompaction(sessionId: string) {
      const state = sessions.get(sessionId)
      if (state) {
        sessions.set(sessionId, { key: state.key, streak: 0 })
      }
    },
    forget: (sessionId: string) => sessions.delete(sessionId)
  }
}
