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

it('counts visible Codex questions and answers without matching hidden reply fields', async () => {
  const journal = findJournal()
  try {
    const text = `<send_user_message_question_reply>
[{"questionItemId":"q1","question":"Keep **literal**?","answer":"Run **both**"},{"question":"Branch?","answer":"release"}]
</send_user_message_question_reply>`
    journal.say(1, 'user', text)
    const count = async (query: string, agent = 'codex') => {
      const result = await findInStructuredAgentSession(journal.reads, 'reply-find', {
        query,
        agent
      })
      return result.totalMatches
    }
    expect(await count('send_user_message_question_reply')).toBe(0)
    expect(await count('questionItemId')).toBe(0)
    expect(await count('answer')).toBe(0)
    expect(await count('**literal**')).toBe(1)
    expect(await count('**both**')).toBe(0)
    expect(await count('both')).toBe(1)
    expect(await count('bothBranch')).toBe(0)
    expect(await count('release')).toBe(1)
    expect(await count('answer', 'claude')).toBe(2)

    journal.say(2, 'assistant', text)
    journal.say(3, 'user', text.replace('"release"', 'null'))
    expect(await count('answer')).toBe(4)
  } finally {
    journal.db.close()
  }
})
