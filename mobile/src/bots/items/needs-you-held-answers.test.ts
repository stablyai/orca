import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('react-native', () => ({
  AppState: { addEventListener: () => ({ remove: () => {} }) }
}))

const { flushNeedsYouAnswers, holdNeedsYouAnswer, NEEDS_YOU_HOLD_MS } =
  await import('./needs-you-held-answers')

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

    holdNeedsYouAnswer('chat:a', send('undone')).undo()
    holdNeedsYouAnswer('item:b', send('timed'))
    await vi.advanceTimersByTimeAsync(NEEDS_YOU_HOLD_MS)
    // A second hold sends the one before it at once: its Undo toast is gone.
    holdNeedsYouAnswer('chat:c', send('replaced'))
    holdNeedsYouAnswer('chat:d', send('failed', 'offline'))
    await flushNeedsYouAnswers()
    await flushNeedsYouAnswers()
    await vi.advanceTimersByTimeAsync(NEEDS_YOU_HOLD_MS * 2)

    expect(sends).toEqual(['timed', 'replaced', 'failed'])
  })
})
