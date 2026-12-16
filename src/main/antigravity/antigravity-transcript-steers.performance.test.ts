// #60355, #70827. Reopening a chat must not reread the matched history for each missing steer.
import { expect, it } from 'vitest'
import { digestAntigravityText } from './antigravity-transcript-prompt-digests'
import { matchAntigravityTranscript } from './antigravity-transcript-steers'
import type {
  AntigravityJournalTurn,
  AntigravityTranscriptTurn
} from './antigravity-transcript-turn-matching'

it('matches a repeated request once per recorded turn when agy omitted the intervening steers', () => {
  const text = 'Check the latest result'
  const digest = digestAntigravityText(text)
  const journal = Array.from({ length: 96 }, (_, i): AntigravityJournalTurn => ({
    userItemId: String(i),
    userTextDigest: digest,
    userTextLength: text.length,
    agyRecordedPrompt: null,
    userTextEmpty: false,
    hasNonText: false,
    importedOnly: false,
    hasAssistText: false,
    assistTextDigest: null,
    startPosition: { sequence: i },
    endPosition: { sequence: i },
    turnItemIds: new Set(),
    unansweredSteer: i % 4 === 3
  }))
  let prompts = 0
  const recorded = Array.from({ length: 72 }, (_, i): AntigravityTranscriptTurn => ({
    user: {
      recordId: String(i),
      role: 'user',
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] },
      bodyDigest: digest,
      get fullText() {
        prompts++
        return text
      },
      boundedText: text
    },
    assistants: [],
    hasAssistText: false,
    fullAssistDigest: null,
    boundedAssistDigest: null
  }))

  const result = matchAntigravityTranscript(journal, recorded)

  expect(result.matchedPrefix).toBe(72)
  expect(result.journalTurns).toHaveLength(72)
  expect(prompts).toBeLessThanOrEqual(72)
})
