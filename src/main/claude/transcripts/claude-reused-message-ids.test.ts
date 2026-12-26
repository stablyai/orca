import { expect, it } from 'vitest'
import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { JournalHistoryItem } from '../../native-chat/agent-session-journal/history/journal-history-items'
import { createClaudeTranscriptImportPlan } from './claude-transcript-import-plan'
import { createClaudeTranscriptItemReader } from './claude-transcript-item-reader'
import { parseJournalHistoryMutations } from '../../native-chat/agent-session-journal/writing/journal-writer-step'
const keyOf = (uuid: string) =>
  agentJournalItemKey({ provider: 'claude', sessionId: 'session', uuid })

// Catch-up from msg2's row has not seen msg1's, so the id's source block still names msg1's reply.
it("restores a reused id's reply onto its own saved frame row, not the source block", async () => {
  const savedReply = (uuid: string, text: string): JournalHistoryItem => {
    const key = keyOf(uuid)
    return {
      key,
      canonicalItemId: key,
      removed: false,
      item: {
        itemId: key,
        revision: 1,
        body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] },
        sequence: 1,
        observedAt: 1
      }
    }
  }
  const saved = new Map(
    [savedReply('block:msg_gw:0', 'First reply.'), savedReply('final-2', 'Second')].map((entry) => [
      entry.key,
      entry
    ])
  )
  const items = await createClaudeTranscriptItemReader(
    {
      historyItems: async (keys) => keys.flatMap((key) => saved.get(key) ?? []),
      claudeHistoryPrompts: async () => []
    },
    'orca',
    [],
    []
  )
  const plan = createClaudeTranscriptImportPlan({
    sessionId: 'orca',
    providerSessionId: 'session',
    epoch: 'epoch',
    items,
    rewound: false,
    check: () => {}
  })
  const msg2 = {
    type: 'assistant',
    uuid: 'final-2',
    sessionId: 'session',
    apiBlockIndex: 0,
    timestamp: '2026-12-05T10:00:00.000Z',
    message: { id: 'msg_gw', role: 'assistant', content: [{ type: 'text', text: 'Second reply.' }] }
  }
  await items.loadRow(msg2, 'session')
  await plan.restore(msg2)
  const mutations =
    (await plan.finish())?.flatMap((entry) =>
      parseJournalHistoryMutations(entry.serializedMutations)
    ) ?? []
  plan.dispose()
  expect(
    mutations.flatMap((row) =>
      row.kind === 'item' ? [[agentJournalItemKey(row.identity), row.body]] : []
    )
  ).toEqual([
    [
      keyOf('final-2'),
      expect.objectContaining({ blocks: [{ type: 'text', text: 'Second reply.' }] })
    ]
  ])
})
