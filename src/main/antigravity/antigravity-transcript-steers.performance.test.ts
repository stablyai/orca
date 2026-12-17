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

it('avoids quadratic prompt rehashing across repeated failed turns inside the alignment budget', () => {
  const largePrompt = 'X'.repeat(8192)
  const largeDigest = digestAntigravityText(largePrompt)
  const donePrompt = 'Done'
  const doneDigest = digestAntigravityText(donePrompt)
  const makeJournalTurn = (
    i: number,
    text: string,
    digest: string,
    unrecordedFailure: boolean
  ): AntigravityJournalTurn => ({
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
    unansweredSteer: false,
    unrecordedFailure
  })

  const journal: AntigravityJournalTurn[] = [
    ...Array.from({ length: 255 }, (_, i) => makeJournalTurn(i, largePrompt, largeDigest, true)),
    makeJournalTurn(255, donePrompt, doneDigest, false)
  ]
  let promptReads = 0
  const makeTranscriptTurn = (
    i: number,
    text: string,
    digest: string
  ): AntigravityTranscriptTurn => ({
    user: {
      recordId: String(i),
      role: 'user',
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] },
      bodyDigest: digest,
      get fullText() {
        promptReads++
        return text
      },
      boundedText: text
    },
    assistants: [],
    hasAssistText: false,
    fullAssistDigest: null,
    boundedAssistDigest: null
  })

  const recorded: AntigravityTranscriptTurn[] = [
    ...Array.from({ length: 200 }, (_, i) => makeTranscriptTurn(i, largePrompt, largeDigest)),
    makeTranscriptTurn(200, donePrompt, doneDigest)
  ]

  const result = matchAntigravityTranscript(journal, recorded)

  expect(result.matchedPrefix).toBe(201)
  expect(result.journalTurns).toHaveLength(201)
  expect(result.alignmentBudgetExceeded).toBeUndefined()
  // Base steer pass (201) + 1 read per optional row (255) + required tail (201) stays linear vs >30k quadratic.
  expect(promptReads).toBeLessThanOrEqual(750)
})

it('avoids quadratic candidate scans when a single failed turn precedes a long matching suffix and trailing rewind', () => {
  const openerPrompt = 'A opener'
  const openerDigest = digestAntigravityText(openerPrompt)
  const openerReply = digestAntigravityText('A reply.')
  const failPrompt = 'Fail prompt'
  const failDigest = digestAntigravityText(failPrompt)
  const extReply = digestAntigravityText('Replied externally.')
  const bodyPrompt = 'B'.repeat(8192)
  const bodyDigest = digestAntigravityText(bodyPrompt)
  const bodyReply = digestAntigravityText('B reply.')
  const rewoundPrompt = 'Rewound C'
  const rewoundDigest = digestAntigravityText(rewoundPrompt)
  const makeJournal = (
    i: number,
    length: number,
    digest: string,
    assistDigest: string | null,
    unrecordedFailure = false
  ): AntigravityJournalTurn => ({
    userItemId: String(i),
    userTextDigest: digest,
    userTextLength: length,
    agyRecordedPrompt: null,
    userTextEmpty: false,
    hasNonText: false,
    importedOnly: false,
    hasAssistText: assistDigest !== null,
    assistTextDigest: assistDigest,
    startPosition: { sequence: i },
    endPosition: { sequence: i },
    turnItemIds: new Set(unrecordedFailure ? [`fail-${i}`] : []),
    unansweredSteer: false,
    unrecordedFailure
  })

  const suffixLength = 500
  const journal: AntigravityJournalTurn[] = [
    makeJournal(0, openerPrompt.length, openerDigest, openerReply),
    makeJournal(1, failPrompt.length, failDigest, null, true),
    ...Array.from({ length: suffixLength }, (_, i) =>
      makeJournal(i + 2, bodyPrompt.length, bodyDigest, bodyReply)
    ),
    makeJournal(suffixLength + 2, rewoundPrompt.length, rewoundDigest, rewoundDigest)
  ]
  let promptReads = 0
  const makeRecorded = (
    i: number,
    text: string,
    digest: string,
    assistDigest: string | null
  ): AntigravityTranscriptTurn => ({
    user: {
      recordId: String(i),
      role: 'user',
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] },
      bodyDigest: digest,
      get fullText() {
        promptReads++
        return text
      },
      boundedText: text
    },
    assistants: [],
    hasAssistText: assistDigest !== null,
    fullAssistDigest: assistDigest,
    boundedAssistDigest: assistDigest
  })

  const recorded: AntigravityTranscriptTurn[] = [
    makeRecorded(0, openerPrompt, openerDigest, openerReply),
    makeRecorded(1, failPrompt, failDigest, extReply),
    ...Array.from({ length: suffixLength }, (_, i) =>
      makeRecorded(i + 2, bodyPrompt, bodyDigest, bodyReply)
    )
  ]

  const result = matchAntigravityTranscript(journal, recorded)

  expect(result.matchedPrefix).toBe(502)
  expect(result.journalTurns).toHaveLength(503)
  expect(result.alignmentBudgetExceeded).toBeUndefined()
  // Single-pass DP + confirmation reads stays linear (~1,005 reads vs >126k quadratic).
  expect(promptReads).toBeLessThanOrEqual(1_500)
})
