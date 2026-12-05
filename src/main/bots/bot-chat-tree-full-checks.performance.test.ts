// Guards PR #54727: a store or database swap made every bot due at once, and their full checks (each a
// build from every record on the host) ran back-to-back on the main thread.
import { afterEach, expect, it, vi } from 'vitest'
import { BotChatTreeFullChecks } from './bot-chat-tree-full-checks'

afterEach(() => {
  vi.useRealTimers()
})

it('runs one full check per stagger window after every bot falls due at once', () => {
  vi.useFakeTimers()
  vi.setSystemTime(100_000)
  const verified: string[] = []
  const checks = new BotChatTreeFullChecks({
    idle: () => true,
    now: () => Date.now(),
    verify: (botId) => {
      verified.push(botId)
      return 5
    }
  })
  try {
    checks.track('bot-1')
    checks.track('bot-2')
    checks.track('bot-3')
    checks.noteChange()
    checks.dueAll()

    vi.advanceTimersByTime(60_000)
    expect(verified).toEqual(['bot-1'])

    vi.advanceTimersByTime(1_999)
    expect(verified).toEqual(['bot-1'])

    vi.advanceTimersByTime(1)
    expect(verified).toEqual(['bot-1', 'bot-2'])

    vi.advanceTimersByTime(10_000)
    expect(verified).toEqual(['bot-1', 'bot-2', 'bot-3'])
  } finally {
    checks.dispose()
  }
})
