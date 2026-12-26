import { expect, it, vi } from 'vitest'
import { BotChangeNotices } from './core/bot-change-notices'
import type { BotChangeScope } from '../../shared/bots/core/bot-change-scope'

it('invalidates the final removed bot without broadcasting unrelated empty-host changes', () => {
  vi.useFakeTimers()
  const roster = new Set(['last'])
  const received: BotChangeScope[] = []
  const notices = new BotChangeNotices({
    hasBots: () => roster.size > 0,
    emit: (s) => received.push(s)
  })
  try {
    roster.delete('last')
    notices.changed({ kinds: ['bot'] })
    notices.changed({ kinds: ['status'] })
    vi.runAllTimers()
    expect(received).toEqual([{ kinds: ['bot'] }])
  } finally {
    notices.dispose()
    vi.useRealTimers()
  }
})
