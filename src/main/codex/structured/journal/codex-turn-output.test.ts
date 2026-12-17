import { expect, it } from 'vitest'
import { selectStructuredAgentSettledTurns } from '../../../../shared/agent-session/view/structured-agent-session-turn-timing'
import { openStopJournal } from '../../../native-chat/agent-session-journal/journal-stop-writer.test-fixture'
import { createCodexJournalTranslator } from './codex-structured-journal-translation'

it('replays each turn’s own output once across tools, repeated reports and missing final usage', () => {
  const chat = openStopJournal({ transitions: true })
  const translator = createCodexJournalTranslator({
    sink: chat.sink,
    primaryThreadId: () => 't',
    sessionId: 'chat-1'
  })
  const send = (method: string, params: unknown, observedAt = 10000) =>
    translator.handle({
      type: 'notification',
      threadId: 't',
      sessionId: 'chat-1',
      method,
      params,
      observedAt
    })
  const usage = (turnId: string, total: number, last: number) =>
    send('thread/tokenUsage/updated', {
      turnId,
      tokenUsage: {
        total: { outputTokens: total },
        last: {
          outputTokens: last,
          reasoningOutputTokens: 10,
          totalTokens: 10000,
          cachedInputTokens: 5000
        },
        modelContextWindow: 200000
      }
    })
  try {
    for (const id of ['first', 'second']) {
      send('turn/started', { turn: { id } })
      send('item/completed', {
        turnId: id,
        item: { type: 'userMessage', id: `user-${id}`, content: [] }
      })
      usage(id, 1021, 21)
      send('thread/compacted', { turnId: id })
      usage(id, 1021, 21)
      send('item/completed', {
        turnId: id,
        item: { type: 'agentMessage', id: 'answer', text: 'OK' }
      })
      usage('other', 3000, 1900)
      if (id === 'first') {
        usage(id, 1154, 133)
      }
      send('turn/completed', { turn: { id, status: 'completed', durationMs: 17683 } }, 27683)
    }
    const turns = selectStructuredAgentSettledTurns(chat.items())
    expect([...turns.values()].map((turn) => turn?.averageTokensPerSecond)).toEqual([9, undefined])
  } finally {
    translator.dispose()
    chat.close()
  }
})
