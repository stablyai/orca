// Stops automatic compaction from looping when compacting can't bring a chat under its threshold.

import type { NativeChatAutoCompactReading } from '#shared/native-chat/settings/native-chat-auto-compact'

/** Loop-guard tuning. */
export const AUTO_COMPACT_GUARD = {
  // A real summary lands far below 80% of the old context; missing that bar means fixed
  // overhead (system prompt, tool definitions) dominates and compacting again won't help.
  minShrinkRatio: 0.8,
  // Only bites when compactions shrink enough yet never get under the threshold; three
  // covers a heavy turn after each without paying for many summaries.
  maxConsecutive: 3,
  // Regrowing past the threshold within five minutes takes unusually heavy reads, and a skip
  // costs only a delay until the next turn. Also how long a send waits for its compaction.
  cooldownMs: 5 * 60_000,
  // One compaction can commit its row more than once (a later revision adds sizes).
  sameCompactionMs: 60_000
} as const

export type AutoCompactPauseReason = 'no-shrink' | 'too-many'

type Reading = Pick<NativeChatAutoCompactReading, 'used' | 'unit'>

type SessionGuard = {
  key: string
  /** Our send, until a compaction row confirms it or the cooldown passes. */
  pending?: { sentAt: number; before?: Reading; previousSentAt?: number }
  /** The reading a confirmed compaction of ours started from, until the next reading measures it. */
  before?: Reading
  streak: number
  lastSentAt?: number
  lastCompactionAt?: number
  paused?: { reason: AutoCompactPauseReason; floor: Reading }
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
  const coolingDown = (state: SessionGuard) =>
    state.lastSentAt !== undefined && now() - state.lastSentAt < AUTO_COMPACT_GUARD.cooldownMs

  return {
    /** Judges this turn's reading; null means nothing is known, so nothing is done. */
    decide(
      sessionId: string,
      key: string,
      reading: NativeChatAutoCompactReading | null
    ): AutoCompactDecision {
      const state = sync(sessionId, key)
      if (!reading) {
        return { kind: 'skip' }
      }
      // The first reading after a confirmed compaction measures it. It includes that turn's
      // growth, so only a context that kept most of its size counts as a failure.
      const before = state.before
      state.before = undefined
      if (
        before?.unit === reading.unit &&
        reading.used > before.used * AUTO_COMPACT_GUARD.minShrinkRatio
      ) {
        state.paused = { reason: 'no-shrink', floor: reading }
        return { kind: 'pause', reason: 'no-shrink' }
      }
      if (state.paused) {
        const { floor } = state.paused
        // Recovers only below both where the pause left it and the threshold, in the same unit.
        if (
          floor.unit !== reading.unit ||
          reading.used >= floor.used ||
          reading.used >= reading.threshold
        ) {
          return { kind: 'skip' }
        }
        state.paused = undefined
      }
      if (reading.used < reading.threshold) {
        state.streak = 0
        return { kind: 'skip' }
      }
      if (state.streak >= AUTO_COMPACT_GUARD.maxConsecutive) {
        state.paused = { reason: 'too-many', floor: reading }
        return { kind: 'pause', reason: 'too-many' }
      }
      return coolingDown(state) ? { kind: 'skip' } : { kind: 'compact' }
    },
    /** Whether the idle-cache compaction must hold off. */
    holdsOff: (sessionId: string, key: string) => {
      const state = sync(sessionId, key)
      return state.paused !== undefined || coolingDown(state)
    },
    /** Just before sending; only a compaction row later says it ran. */
    sent(sessionId: string, key: string, before?: Reading) {
      const state = sync(sessionId, key)
      const sentAt = now()
      state.pending = {
        sentAt,
        ...(before ? { before: { used: before.used, unit: before.unit } } : {}),
        ...(state.lastSentAt === undefined ? {} : { previousSentAt: state.lastSentAt })
      }
      state.lastSentAt = sentAt
    },
    /** The host refused the send outright: as if it never happened. */
    refused(sessionId: string) {
      const state = sessions.get(sessionId)
      if (!state?.pending) {
        return
      }
      state.lastSentAt = state.pending.previousSentAt
      state.pending = undefined
    },
    /** A compaction row was committed: ours if one is pending, else the person's or the agent's. */
    compacted(sessionId: string) {
      const state = sessions.get(sessionId)
      const at = now()
      if (
        !state ||
        (state.lastCompactionAt !== undefined &&
          at - state.lastCompactionAt < AUTO_COMPACT_GUARD.sameCompactionMs)
      ) {
        return
      }
      state.lastCompactionAt = at
      const pending = state.pending
      state.pending = undefined
      if (pending && at - pending.sentAt < AUTO_COMPACT_GUARD.cooldownMs) {
        state.streak += 1
        state.before = pending.before
        return
      }
      state.paused = undefined
      state.streak = 0
      state.before = undefined
    },
    forget: (sessionId: string) => sessions.delete(sessionId)
  }
}
