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

export type AutoCompactPauseReason = 'no-shrink' | 'still-over' | 'too-many'

type SessionGuard = {
  key: string
  /** The reading our last compaction started from, until a fresh reading measures the result. */
  before?: NativeChatAutoCompactReading & { sentAt: number }
  streak: number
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

  const measure = (state: SessionGuard, reading: NativeChatAutoCompactReading) => {
    const before = state.before
    if (!before || reading.capturedAt < before.sentAt) {
      return null
    }
    state.before = undefined
    if (reading.used >= reading.threshold) {
      return 'still-over' as const
    }
    return reading.used > before.used * AUTO_COMPACT_GUARD.minShrinkRatio
      ? ('no-shrink' as const)
      : null
  }

  return {
    /** Judges one settled reading; `reading` null means nothing is known, so nothing is done. */
    decide(
      sessionId: string,
      key: string,
      reading: NativeChatAutoCompactReading | null
    ): AutoCompactDecision {
      const state = sync(sessionId, key)
      if (!reading) {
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
      if (
        state.lastSentAt !== undefined &&
        now() - state.lastSentAt < AUTO_COMPACT_GUARD.cooldownMs
      ) {
        return { kind: 'skip' }
      }
      return { kind: 'compact' }
    },
    isPaused: (sessionId: string, key: string) => sync(sessionId, key).paused !== undefined,
    /** Call just before sending; `reading` is absent for compactions with no threshold reading. */
    sent(sessionId: string, key: string, reading?: NativeChatAutoCompactReading) {
      const state = sync(sessionId, key)
      const sentAt = now()
      state.lastSentAt = sentAt
      if (reading) {
        state.streak += 1
        state.before = { ...reading, sentAt }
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
