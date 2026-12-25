import { expect, it } from 'vitest'
import { addSyntheticSession, openSessionSearchHarness } from './session-search-engine-test-fixture'

it('finds words written inside a path or before a full stop, after those written alone', async () => {
  const index = await openSessionSearchHarness('ss-inner-words')
  try {
    const texts = [
      'Open refundService.ts',
      'refund refund service: rounding is wrong in src/billing/refundService.ts:42',
      // Has every piece of refundService.ts, but in two other files.
      'Edited src/billing/refundService.js and src/index.ts',
      'We need a retry queue for the webhooks',
      'Add a retry queue.',
      'The queue will retry'
    ]
    texts.forEach((text, at) => addSyntheticSession(index.db, { id: at + 1, text }))
    addSyntheticSession(index.db, { id: 7, text: 'Done', toolText: 'retry queue.' })
    addSyntheticSession(index.db, {
      id: 8,
      text: 'See src/billing/refundService.ts',
      toolText: 'rounding'
    })
    const ids = (query: string, scope: 'all' | 'conversation'): string[] =>
      index.engine.search({ query, scope }).hits.map((hit) => hit.sessionId)

    expect(ids('refundService.ts', 'conversation')).toEqual(['1', '8', '2'])
    expect(ids('retry queue', 'conversation')).toEqual(['4', '5'])
    expect(ids('rounding refundService.ts', 'conversation')).toEqual(['2', '1'])
  } finally {
    await index.close()
  }
})

it.each([
  {
    query: 'retry queue',
    first: 'The webhook jobs need a retry queue.',
    others: [
      'The queue should retry webhook 1 after a failure',
      'The queue should retry webhook 2 after a failure'
    ]
  },
  {
    query: 'refundService.ts',
    first: 'Rounding is wrong in src/billing/refundService.ts:42',
    others: ['refundService rounds down', 'Rename refundService']
  },
  {
    query: 'rounding refundService.ts',
    first: 'rounding is wrong in src/billing/refundService.ts:42',
    others: ['refundService.ts has a bug', 'rounding bug elsewhere']
  },
  {
    // The .js files are one letter away, but the path proves the typed name is no typo of theirs.
    query: 'refundService.ts',
    first: 'fails in src/billing/refundService.ts:42',
    others: ['Open refundService.js', 'Close refundService.js'],
    // They share only pieces, which this scope does not search.
    inConversation: 1
  }
])(
  'lists "$first" before the looser matches for "$query", and keeps those',
  async ({ query, first, others, inConversation = others.length + 1 }) => {
    const index = await openSessionSearchHarness('ss-inner-words')
    try {
      ;[first, ...others].forEach((text, at) => addSyntheticSession(index.db, { id: at + 1, text }))
      const all = index.engine.search({ query, scope: 'all' }).hits
      const conversation = index.engine.search({ query, scope: 'conversation' }).hits

      expect([all.length, conversation.length]).toEqual([others.length + 1, inConversation])
      expect([all[0].sessionId, conversation[0].sessionId]).toEqual(['1', '1'])
      for (const hit of [...all, ...conversation]) {
        expect(hit.evidence?.snippet).toContain('[[')
      }
    } finally {
      await index.close()
    }
  }
)
