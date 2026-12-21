// #60355, #70827. Reopening a chat must not reread the matched history for each missing steer.
import { expect, it } from 'vitest'
import {
  createAntigravityPromptMatchCache,
  digestAntigravityText,
  matchesAntigravityAttachmentPromptText,
  matchesAntigravityPromptText
} from './antigravity-transcript-prompt-digests'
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
      boundedText: text,
      finalReply: false
    },
    assistants: [],
    finalReply: false,
    hasAssistText: false,
    fullAssistDigest: null,
    boundedAssistDigest: null
  }))

  const result = matchAntigravityTranscript(journal, recorded)

  expect(result.matchedPrefix).toBe(72)
  expect(result.journalTurns).toHaveLength(72)
  expect(prompts).toBeLessThanOrEqual(72)

  const repliedStep = { ...recorded[0]!, hasAssistText: true, fullAssistDigest: digest }
  expect(
    matchAntigravityTranscript(
      Array.from({ length: 800 }, (_, i) => ({
        ...journal[0]!,
        userItemId: `f-${i}`,
        hasAssistText: i % 2 === 1,
        unansweredSteer: false,
        unrecordedFailure: i % 2 === 0
      })),
      Array.from({ length: 400 }, () => repliedStep)
    ).alignmentBudgetExceeded
  ).toBe(true)

  // Work/byte budget bounds context-prefix scanning independently of cell (262,144) and comparison (32,768) caps.
  const ctxPrefix = `[Orca: your live work now]\n<<<\n${'x'.repeat(60_000)}\n>>\n`
  const makeStep = (fullText: string, i: number): AntigravityTranscriptTurn => ({
    ...repliedStep,
    user: { ...repliedStep.user!, recordId: `w-${i}`, fullText, boundedText: fullText }
  })
  const makeFail = (t: string, i: number): AntigravityJournalTurn => ({
    ...journal[0]!,
    userItemId: `w-${i}`,
    userTextDigest: digestAntigravityText(t),
    userTextLength: t.length,
    hasAssistText: i === 149,
    unansweredSteer: false,
    unrecordedFailure: i < 149
  })
  expect(
    matchAntigravityTranscript(
      Array.from({ length: 150 }, (_, i) => makeFail(`p-${i}`, i)),
      Array.from({ length: 150 }, (_, i) => makeStep(`${ctxPrefix}other-${i}`, i))
    ).alignmentBudgetExceeded
  ).toBe(true)

  // Length pruning in attachment matching stays active under prompt-match caching, and \n\n skips context-prefix parsing.
  const lead = '@src/very/long/first.ts @src/very/long/second.ts fix'
  const leadDigest = digestAntigravityText(lead)
  const cached = createAntigravityPromptMatchCache()
  const withSixRefs = `${lead} @1 @2 @3 @4 @5 @6`
  expect(matchesAntigravityAttachmentPromptText(withSixRefs, leadDigest, lead.length)).toBe(true)
  expect(matchesAntigravityAttachmentPromptText(withSixRefs, leadDigest, lead.length, cached)).toBe(
    true
  )
  expect(
    matchesAntigravityPromptText(
      `[Orca: your live work now]\n<<<\nbody\n>>>\n\n${lead}`,
      leadDigest,
      lead.length,
      false,
      cached
    )
  ).toBe(true)
  expect(cached.contextPrefixes.size).toBe(0)
})
