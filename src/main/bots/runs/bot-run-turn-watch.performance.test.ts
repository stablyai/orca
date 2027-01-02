import { expect, it, vi } from 'vitest'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { watchBotTurnEnds } from './bot-run-turn-watch'

// #98893: A run waiting for its usage limit to reset keeps its watch for days, beside every other chat.
it('keeps nothing for chats that finish elsewhere while a watch stays open', () => {
  let emit: Parameters<StructuredAgentSessionHost['subscribeTurnCompletions']>[0]['emit'] = () => {}
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an unsent watch only subscribes to completions
  const watch = watchBotTurnEnds({
    subscribeTurnCompletions: (s: { emit: typeof emit }) => ((emit = s.emit), () => {})
  } as unknown as StructuredAgentSessionHost)
  const stored = vi.spyOn(Map.prototype, 'set')
  try {
    for (let i = 0; i < 1_000; i++) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the watch reads only the session id
      emit({ type: 'completion', completion: { sessionId: `other-${i}` } } as Parameters<
        typeof emit
      >[0])
    }
    expect(stored.mock.calls.filter(([k]) => String(k).startsWith('other-'))).toHaveLength(0)
  } finally {
    stored.mockRestore()
    watch.dispose()
  }
})
