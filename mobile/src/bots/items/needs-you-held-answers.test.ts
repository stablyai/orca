import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('react-native', () => ({
  AppState: { addEventListener: () => ({ remove: () => {} }) }
}))

const {
  flushNeedsYouAnswers,
  holdItemsClose,
  holdNeedsYouAnswer,
  NEEDS_YOU_HOLD_MS,
  sendHeldCloses
} = await import('./needs-you-held-answers')

afterEach(() => {
  vi.useRealTimers()
})

describe('held Needs you answers', () => {
  it('sends each answer exactly once unless it was undone', async () => {
    vi.useFakeTimers()
    const sends: string[] = []
    const send =
      (name: string, failure: string | null = null) =>
      async () => {
        sends.push(name)
        return failure
      }

    holdNeedsYouAnswer('chat:a', 'Yes', send('undone')).undo()
    holdNeedsYouAnswer('item:b', 'Yes', send('timed'))
    await vi.advanceTimersByTimeAsync(NEEDS_YOU_HOLD_MS)
    // A second answer leaves the one before it its own Undo time.
    const first = holdNeedsYouAnswer('chat:c', 'Yes', send('taken back'))
    holdNeedsYouAnswer('chat:d', 'Yes', send('failed', 'offline'))
    expect(first.undo()).toBe(true)
    // A close goes before any later write to its item, and not twice.
    holdItemsClose('host', [], 'canceled', send('closed'))
    await sendHeldCloses()
    await flushNeedsYouAnswers()
    await flushNeedsYouAnswers()
    await vi.advanceTimersByTimeAsync(NEEDS_YOU_HOLD_MS * 2)

    expect(sends).toEqual(['timed', 'closed', 'failed'])
  })
})
