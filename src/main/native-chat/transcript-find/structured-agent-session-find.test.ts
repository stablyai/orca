import { expect, it } from 'vitest'
import { FindParams } from '#shared/rpc-contract/structured-agent-session/structured-agent-session-params'
import { findTextMatchRanges } from '#shared/text-search/text-match-ranges'
import { findInStructuredAgentSession } from './structured-agent-session-find'
import { findJournal } from './structured-agent-session-find.test-fixture'

it('keeps host occurrences aligned with text ranges when clients use different I folding', async () => {
  const journal = findJournal()
  try {
    const text = '🤖 ıx ix'
    journal.say(1, 'assistant', text)
    const firstHit = async (foldSearchVariants: true | 'turkish-i') => {
      const { sessionId, ...request } = FindParams.parse({
        sessionId: 'shared-find',
        query: 'ix',
        foldSearchVariants,
        index: 0
      })
      const { match, totalMatches } = await findInStructuredAgentSession(
        journal.reads,
        sessionId,
        request
      )
      const ranges = findTextMatchRanges(text, request.query, request)
      return { totalMatches, first: match && ranges[match.occurrence] }
    }
    expect(await firstHit(true)).toEqual({ totalMatches: 1, first: { start: 6, end: 8 } })
    expect(await firstHit('turkish-i')).toEqual({ totalMatches: 2, first: { start: 3, end: 5 } })
  } finally {
    journal.db.close()
  }
})
