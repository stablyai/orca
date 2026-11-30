import { describe, expect, it } from 'vitest'
import type { NativeChatUsageLimitCut } from '../../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import {
  finishUsageLimitDockLeave,
  initialUsageLimitDockState,
  nextUsageLimitDockState,
  resolveActiveUsageLimitStop,
  type UsageLimitDockStop
} from './native-chat-usage-limit-dock-state'

function stopFor(turnItemId: string, resetsAt = 1_800_000_000_000): UsageLimitDockStop {
  const cut: NativeChatUsageLimitCut = { turnItemId, resetsAt }
  const resolved = resolveActiveUsageLimitStop([], cut, 'Codex')
  if (!resolved) {
    throw new Error('Expected synthetic usage-limit stop')
  }
  return resolved
}

describe('usage-limit dock state machine', () => {
  it('keeps an unresolved stop visible when Continue is in flight or blocked, and restores actionability on failure', () => {
    const stop = stopFor('turn-1')
    const active = initialUsageLimitDockState('host-a:sess-1:epoch-1', stop, true)
    expect(active).toEqual({
      scopeKey: 'host-a:sess-1:epoch-1',
      phase: 'active',
      stop,
      actionable: true
    })

    // Sending Continue or hitting sendBlockedReason drops usageLimitTurnItemId (actionable=false),
    // while usageLimitCut stays non-null: the card must NOT enter leaving/fade-out.
    const sending = nextUsageLimitDockState(active, {
      scopeKey: 'host-a:sess-1:epoch-1',
      current: stop,
      actionable: false,
      reducedMotion: false
    })
    expect(sending.phase).toBe('active')
    expect(sending.actionable).toBe(false)
    expect(sending.stop).toBe(stop)

    // Send returned/failed: actionable flips back to true with the same stop intact.
    const restored = nextUsageLimitDockState(sending, {
      scopeKey: 'host-a:sess-1:epoch-1',
      current: stop,
      actionable: true,
      reducedMotion: false
    })
    expect(restored.phase).toBe('active')
    expect(restored.actionable).toBe(true)
    expect(restored.stop).toBe(stop)
  })

  it('fades only on confirmed resume in the same scope, clears immediately on reduced motion or scope change, and interrupts leave on a new stop', () => {
    const first = stopFor('turn-1')
    const second = stopFor('turn-2')
    const active = initialUsageLimitDockState('host-a:sess-1:epoch-1', first, true)

    // Confirmed resume (cut === null) under normal motion enters leaving while holding the snapshot.
    const leaving = nextUsageLimitDockState(active, {
      scopeKey: 'host-a:sess-1:epoch-1',
      current: null,
      actionable: false,
      reducedMotion: false
    })
    expect(leaving).toEqual({
      scopeKey: 'host-a:sess-1:epoch-1',
      phase: 'leaving',
      stop: first,
      actionable: false
    })

    // A new stop arriving mid-fade replaces the snapshot immediately.
    const interrupted = nextUsageLimitDockState(leaving, {
      scopeKey: 'host-a:sess-1:epoch-1',
      current: second,
      actionable: true,
      reducedMotion: false
    })
    expect(interrupted).toEqual({
      scopeKey: 'host-a:sess-1:epoch-1',
      phase: 'active',
      stop: second,
      actionable: true
    })

    // Reduced motion clears straight to idle without waiting on animationend.
    const reducedClear = nextUsageLimitDockState(interrupted, {
      scopeKey: 'host-a:sess-1:epoch-1',
      current: null,
      actionable: false,
      reducedMotion: true
    })
    expect(reducedClear).toEqual({
      scopeKey: 'host-a:sess-1:epoch-1',
      phase: 'idle',
      stop: null,
      actionable: false
    })

    // Scope change (tab/session/epoch switch) never fades a previous chat's card onto the new chat.
    const switched = nextUsageLimitDockState(active, {
      scopeKey: 'host-a:sess-2:epoch-1',
      current: null,
      actionable: false,
      reducedMotion: false
    })
    expect(switched).toEqual({
      scopeKey: 'host-a:sess-2:epoch-1',
      phase: 'idle',
      stop: null,
      actionable: false
    })

    // Completing animationend clears leaving -> idle.
    expect(finishUsageLimitDockLeave(leaving)).toEqual({
      scopeKey: 'host-a:sess-1:epoch-1',
      phase: 'idle',
      stop: null,
      actionable: false
    })
  })

  it('synthesizes a fallback stop from the journal cut when projected messages omit the notice block', () => {
    const cut: NativeChatUsageLimitCut = { turnItemId: 'turn-missing', resetsAt: 1_800_000_000_000 }
    const fallback = resolveActiveUsageLimitStop([], cut, 'Codex')
    expect(fallback?.turnItemId).toBe('turn-missing')
    expect(fallback?.failure).toEqual({
      kind: 'usageLimitReached',
      usageLimit: { resetsAt: 1_800_000_000_000 }
    })
    expect(fallback?.block.usageLimitTurnItemId).toBe('turn-missing')
  })
})
