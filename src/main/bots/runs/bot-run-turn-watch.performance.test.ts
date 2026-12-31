import { expect, it, vi } from 'vitest'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { watchBotTurnEnds } from './bot-run-turn-watch'

// A run waiting for its usage limit to reset keeps its watch for days, beside every other chat.
it('keeps nothing for chats that finish elsewhere while a watch stays open', () => {
  let emit: Parameters<StructuredAgentSessionHost['subscribeTurnCompletions']>[0]['emit'] = () => {}
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an unsent watch only subscribes to completions
  const host = {
    subscribeTurnCompletions: (subscriber: { emit: typeof emit }) => {
      emit = subscriber.emit
      return () => {}
    }
  } as unknown as StructuredAgentSessionHost
  const watch = watchBotTurnEnds(host)
  const stored = vi.spyOn(Map.prototype, 'set')
  try {
    for (let i = 0; i < 1_000; i++) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the watch reads only the session id
      emit({ type: 'completion', completion: { sessionId: `other-${i}` } } as Parameters<
        typeof emit
      >[0])
    }
    const kept = stored.mock.calls.filter(([key]) => String(key).startsWith('other-')).length
    expect(kept).toBe(0)
  } finally {
    stored.mockRestore()
    watch.dispose()
  }
})
