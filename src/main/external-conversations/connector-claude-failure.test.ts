import { expect, it } from 'vitest'
import { readAgentJournalTurn } from '../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { openStopJournal } from '../native-chat/agent-session-journal/journal-stop-writer.test-fixture'
import { createClaudeJournalTranslator } from '../claude/structured/journal/claude-structured-journal-translation'
import { replyEventsOf } from '../connector-cloud/connector-reply-outbox'
import { endedTurn } from './external-conversation-ended-turn'
import { connectorFailure } from './external-conversation-failure'

it.each([
  [
    'error_during_execution',
    503,
    'API Error: 503 All accounts are temporarily unavailable',
    'Service temporarily unavailable (503)'
  ],
  ['success', 529, 'API Error: 529 Overloaded', 'API Error: 529 Overloaded'],
  [
    'error_during_execution',
    500,
    'API Error: 500 Internal server error',
    'API Error: 500 Internal Server Error'
  ],
  ['success', 503, 'API Error: 503 All accounts are temporarily unavailable <!channel>', undefined]
] as const)(
  'reads a Claude %s %i failure at the end cursor without exposing private diagnostics',
  async (subtype, status, result, expected) => {
    const journal = openStopJournal({ transitions: true })
    try {
      const translator = createClaudeJournalTranslator({ sink: journal.sink })
      const send = (message: Record<string, unknown>, startsTurn?: true) =>
        translator.handle({
          type: 'message',
          sessionId: 'chat-1',
          observedAt: startsTurn ? 1_000 : 1_200,
          message: { session_id: 'test', parent_tool_use_id: null, ...message },
          ...(startsTurn ? { startsTurn } : {})
        })
      send(
        {
          type: 'user',
          uuid: 'prompt-1',
          message: { role: 'user', content: [{ type: 'text', text: 'test' }] }
        },
        true
      )
      send({
        type: 'result',
        uuid: 'result-1',
        subtype,
        is_error: true,
        num_turns: 1,
        terminal_reason: 'api_error',
        api_error_status: status,
        result
      })
      const items = journal.items()
      const turn = items.find((item) => readAgentJournalTurn(item.body)?.outcome === 'failure')
      if (!turn) {
        throw new Error('No failed turn')
      }
      // The turn row keeps its opening sequence. The event revising it carries the end cursor.
      const end = journal.db
        .prepare(`
          SELECT max(sequence) AS seq FROM journal_events, json_each(changes_json, '$.items') AS changed
          WHERE json_extract(changed.value, '$.itemId') = ?
        `)
        .get(turn.itemId)
      const cursor = { epoch: 'e', sequence: Number(end?.seq) }
      const chat = {
        journalReads: async () => ({
          operationWindow: async () => ({ snapshot: { items, submissions: [], cursor } }),
          canonicalItemIds: async () => []
        })
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: endedTurn reads only this journal window and its opener aliases.
      const read = await endedTurn(chat as never, 'chat-1', turn.itemId, cursor)
      const failure = connectorFailure(read.failure, 'claude')
      const [event] = replyEventsOf([
        {
          account: 'ada',
          deliveryId: 'd1',
          conversation: { source: 'slack', externalId: 'T0TEAM:C0CHANNEL:1.0:U0BOT' },
          sessionId: 'chat-1',
          epoch: 'e',
          messageId: 'm1',
          queued: false,
          fill: { outcome: 'failed', answerDeliveryId: 'd1', filledAt: 1, failure }
        }
      ])
      expect(event?.outcome).toBe('failed')
      expect(event?.prose).toBeUndefined()
      expect(event?.failure?.providerError).toBe(expected)
      expect(JSON.stringify(event)).not.toContain('All accounts')
    } finally {
      journal.close()
    }
  }
)
