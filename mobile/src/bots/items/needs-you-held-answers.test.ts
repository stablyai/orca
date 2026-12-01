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
    const failed: string[] = []
    const send =
      (name: string, failure: string | null = null) =>
      async () => {
        sends.push(name)
        return failure
      }
    const onFailed = (message: string) => failed.push(message)

    const undone = holdNeedsYouAnswer('chat:a', '1', send('undone'), onFailed)
    undone.undo()
    holdNeedsYouAnswer('item:b', 'e1', send('timed'), onFailed)
    await vi.advanceTimersByTimeAsync(NEEDS_YOU_HOLD_MS)
    // A second hold sends the one before it at once: its Undo toast is gone.
    holdNeedsYouAnswer('chat:c', '2', send('replaced'), onFailed)
    holdNeedsYouAnswer('chat:d', '3', send('failed', 'offline'), onFailed)
    await flushNeedsYouAnswers()
    await flushNeedsYouAnswers()
    await vi.advanceTimersByTimeAsync(NEEDS_YOU_HOLD_MS * 2)

    expect(sends).toEqual(['timed', 'replaced', 'failed'])
    // No list shows here, so the failure waits for the next one rather than a toast nobody sees.
    expect(failed).toEqual([])
  })
})
