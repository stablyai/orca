// #60355, #70827, #71454. Reopening a chat must not reread matched history for missing steers or rehash/rescan quadratically across unrecorded failed turns.
import type * as NodeCrypto from 'node:crypto'
import { expect, it, vi } from 'vitest'

let sha256Calls = 0

vi.mock('node:crypto', async (original) => {
  const actual = await original<typeof NodeCrypto>()
  const createHash: typeof actual.createHash = (algorithm, options) => {
    if (algorithm === 'sha256') {
      sha256Calls++
    }
    return actual.createHash(algorithm, options)
  }
  return {
    ...actual,
    createHash
  }
})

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

// Guards #71454: avoid quadratic SHA-256 rehashing across optional failed turns inside alignment budget.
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

  sha256Calls = 0
  const result = matchAntigravityTranscript(journal, recorded)

  expect(result.matchedPrefix).toBe(201)
  expect(result.journalTurns).toHaveLength(201)
  expect(result.alignmentBudgetExceeded).toBeUndefined()
  // Base steer pass (201) + 1 read per optional row (255) + required tail (201) stays linear vs >30k quadratic.
  expect(promptReads).toBeLessThanOrEqual(750)
  // Cache reuses the repeated exact-text digest (2 hashes vs 401 without cache reuse or >31k without next[s] skipping).
  expect(sha256Calls).toBeLessThanOrEqual(10)
})

// Guards #71454: clean-DP comparisons (when next[s] is already set) and required-tail DP rows must reuse exact-text SHA-256 digests.
it('reuses exact-text SHA-256 digests across clean-path and required-tail DP comparisons', () => {
  const largePrompt = 'X'.repeat(8192)
  const largeDigest = digestAntigravityText(largePrompt)
  const replyDigest = digestAntigravityText('Reply')
  const extReplyDigest = digestAntigravityText('External reply')

  const makeJournalTurn = (
    i: number,
    unrecordedFailure: boolean,
    assistTextDigest: string | null
  ): AntigravityJournalTurn => ({
    userItemId: String(i),
    userTextDigest: largeDigest,
    userTextLength: largePrompt.length,
    agyRecordedPrompt: null,
    userTextEmpty: false,
    hasNonText: false,
    importedOnly: false,
    hasAssistText: assistTextDigest !== null,
    assistTextDigest,
    startPosition: { sequence: i },
    endPosition: { sequence: i },
    turnItemIds: new Set(),
    unansweredSteer: false,
    unrecordedFailure
  })

  const makeTranscriptTurn = (
    i: number,
    assistTextDigest: string | null
  ): AntigravityTranscriptTurn => ({
    user: {
      recordId: String(i),
      role: 'user',
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: largePrompt }] },
      bodyDigest: largeDigest,
      fullText: largePrompt,
      boundedText: largePrompt
    },
    assistants: [],
    hasAssistText: assistTextDigest !== null,
    fullAssistDigest: assistTextDigest,
    boundedAssistDigest: assistTextDigest
  })

  const journal: AntigravityJournalTurn[] = [
    makeJournalTurn(0, true, null),
    makeJournalTurn(1, false, extReplyDigest),
    ...Array.from({ length: 126 }, (_, i) => makeJournalTurn(i + 2, true, null)),
    ...Array.from({ length: 128 }, (_, i) => makeJournalTurn(i + 128, false, replyDigest))
  ]

  const recorded: AntigravityTranscriptTurn[] = [
    makeTranscriptTurn(0, extReplyDigest),
    ...Array.from({ length: 70 }, (_, i) => makeTranscriptTurn(i + 1, null)),
    ...Array.from({ length: 128 }, (_, i) => makeTranscriptTurn(i + 71, replyDigest))
  ]

  sha256Calls = 0
  const result = matchAntigravityTranscript(journal, recorded)

  expect(result.matchedPrefix).toBe(199)
  expect(result.journalTurns).toHaveLength(199)
  expect(result.alignmentBudgetExceeded).toBeUndefined()
  // Exact-text cache computes each distinct prompt digest once (vs >10k SHA-256 calls without reuse).
  expect(sha256Calls).toBeLessThanOrEqual(10)
})

// Guards #71454: avoid quadratic candidate scans after a failed turn with a long matching suffix.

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

  sha256Calls = 0
  const result = matchAntigravityTranscript(journal, recorded)

  expect(result.matchedPrefix).toBe(502)
  expect(result.journalTurns).toHaveLength(503)
  expect(result.alignmentBudgetExceeded).toBeUndefined()
  // Single-pass DP + confirmation reads stays linear (~1,005 reads vs >126k quadratic).
  expect(promptReads).toBeLessThanOrEqual(1_500)
  expect(sha256Calls).toBeLessThanOrEqual(20)
})
