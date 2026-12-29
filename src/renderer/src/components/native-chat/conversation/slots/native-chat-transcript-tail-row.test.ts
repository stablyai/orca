import { afterEach, expect, it, vi } from 'vitest'
import type { NativeChatLiveTail } from '#shared/native-chat/tools/native-chat-live-step'
import { nativeChatElapsedSeconds } from '#shared/native-chat/transcript/turns/native-chat-turn-status'
import { seeNativeChatLiveStep } from './native-chat-transcript-tail-row'

const START = 1_700_000_000_000
const LATER = START + 30_000

// Switching chats unmounts this view. The thinking line used to latch Date.now() in component
// state, so coming back showed 0 seconds while the same round was still running.
const thinking: NativeChatLiveTail = { kind: 'quiet', id: 'pause-1', thoughts: [0] }
const source = { transcriptKey: 'session-a', liveTurnKey: 'turn-1', heldUp: false }

afterEach(() => {
  vi.restoreAllMocks()
})

it('keeps the thinking start across an unmount and a return to the session', () => {
  const now = vi.spyOn(Date, 'now').mockReturnValue(START)
  const first = seeNativeChatLiveStep(null, thinking, source)
  expect(first.startedAt).toBe(START)

  now.mockReturnValue(LATER)
  const elsewhere = seeNativeChatLiveStep(null, thinking, {
    ...source,
    transcriptKey: 'session-b'
  })
  const remounted = seeNativeChatLiveStep(null, thinking, source)
  const returned = seeNativeChatLiveStep(elsewhere, thinking, source)
  const nextRound = seeNativeChatLiveStep(
    null,
    { kind: 'quiet', id: 'pause-2', thoughts: [1] },
    source
  )

  expect(remounted.startedAt).toBe(START)
  expect(returned.startedAt).toBe(START)
  expect(nativeChatElapsedSeconds(remounted.startedAt, LATER, LATER)).toBe(30)
  expect(nativeChatElapsedSeconds(returned.startedAt, LATER, LATER)).toBe(30)
  expect(nextRound.startedAt).toBe(LATER)
})
