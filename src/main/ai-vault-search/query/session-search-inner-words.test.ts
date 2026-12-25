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
    const ids = (query: string): string[] =>
      index.engine.search({ query }).hits.map((hit) => hit.sessionId)

    expect(ids('refundService.ts')).toEqual(['1', '2'])
    expect(ids('billing/refundService.ts')).toEqual(['2'])
    expect(ids('rounding refundService.ts')).toEqual(['2'])
    expect(ids('retry queue')).toEqual(['4', '5'])

    addSyntheticSession(index.db, { id: 7, text: 'Done', toolText: 'retry queue.' })
    addSyntheticSession(index.db, {
      id: 8,
      text: 'See src/billing/refundService.ts',
      toolText: 'rounding'
    })
    const conversationIds = (query: string): string[] =>
      index.engine.search({ query, scope: 'conversation' }).hits.map((hit) => hit.sessionId)
    expect(conversationIds('retry queue')).toEqual(['4', '5'])
    expect(conversationIds('rounding refundService.ts')).toEqual(['2'])
  } finally {
    await index.close()
  }
})
