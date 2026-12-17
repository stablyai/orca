import { expect, it } from 'vitest'
import { digestAntigravityText } from './antigravity-transcript-prompt-digests'
import { matchAntigravityTranscript } from './antigravity-transcript-steers'
import {
  antigravityRewindIsConfirmed,
  type AntigravityJournalTurn,
  type AntigravityTranscriptTurn
} from './antigravity-transcript-turn-matching'

function mkSyntheticJournalTurn(
  index: number,
  text: string,
  flags?: Partial<Pick<AntigravityJournalTurn, 'unansweredSteer' | 'unrecordedFailure'>> & {
    turnItemIds?: readonly string[]
    assistText?: string
  }
): AntigravityJournalTurn {
  const assistText = flags?.assistText
  return {
    userItemId: `orca:${index}`,
    userTextDigest: digestAntigravityText(text),
    userTextLength: text.length,
    agyRecordedPrompt: null,
    userTextEmpty: false,
    hasNonText: false,
    importedOnly: false,
    hasAssistText: assistText !== undefined,
    assistTextDigest: assistText !== undefined ? digestAntigravityText(assistText) : null,
    startPosition: { sequence: index },
    endPosition: { sequence: index },
    turnItemIds: new Set(flags?.turnItemIds),
    unansweredSteer: flags?.unansweredSteer === true,
    unrecordedFailure: flags?.unrecordedFailure === true
  }
}

function mkSyntheticTranscriptTurn(
  index: number,
  text: string,
  assistText?: string
): AntigravityTranscriptTurn {
  const assistDigest = assistText !== undefined ? digestAntigravityText(assistText) : null
  return {
    user: {
      recordId: `step:${index}`,
      role: 'user',
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] },
      bodyDigest: digestAntigravityText(text),
      fullText: text,
      boundedText: text
    },
    assistants: [],
    hasAssistText: assistText !== undefined,
    fullAssistDigest: assistDigest,
    boundedAssistDigest: assistDigest
  }
}

function expectUnconfirmedRewind(
  result: ReturnType<typeof matchAntigravityTranscript>,
  transcriptTurns: readonly AntigravityTranscriptTurn[]
): void {
  expect(
    antigravityRewindIsConfirmed(result.journalTurns, transcriptTurns, result.matchedPrefix)
  ).toBe(false)
}

it('guards reverse-order duplicate retries, preserves anchored later turns, and skips contiguous failed runs', () => {
  const reverseDuplicateRetryTranscript = [
    mkSyntheticTranscriptTurn(0, 'A', 'A reply.'),
    mkSyntheticTranscriptTurn(1, 'X', 'Other reply.'),
    mkSyntheticTranscriptTurn(2, 'X', 'Success reply.')
  ]
  const reverseDuplicateRetry = matchAntigravityTranscript(
    [
      mkSyntheticJournalTurn(0, 'A', { assistText: 'A reply.' }),
      mkSyntheticJournalTurn(1, 'X', { unrecordedFailure: true, turnItemIds: ['turn-fx'] }),
      mkSyntheticJournalTurn(2, 'X', { assistText: 'Success reply.' })
    ],
    reverseDuplicateRetryTranscript
  )
  expect(reverseDuplicateRetry.matchedPrefix).toBe(1)
  expectUnconfirmedRewind(reverseDuplicateRetry, reverseDuplicateRetryTranscript)

  const positiveSamePromptContinue = matchAntigravityTranscript(
    [
      mkSyntheticJournalTurn(0, 'A', { assistText: 'A reply.' }),
      mkSyntheticJournalTurn(1, 'X', { unrecordedFailure: true, turnItemIds: ['turn-fx'] }),
      mkSyntheticJournalTurn(2, 'X', { assistText: 'Success reply.' })
    ],
    [
      mkSyntheticTranscriptTurn(0, 'A', 'A reply.'),
      mkSyntheticTranscriptTurn(1, 'X', 'Success reply.'),
      mkSyntheticTranscriptTurn(2, 'X', 'New reply.')
    ]
  )
  expect(positiveSamePromptContinue.matchedPrefix).toBe(2)
  expect(positiveSamePromptContinue.journalTurns.map((turn) => turn.userItemId)).toEqual([
    'orca:0',
    'orca:2'
  ])

  const anchoredLaterNative = matchAntigravityTranscript(
    [
      mkSyntheticJournalTurn(0, 'A', { assistText: 'A reply.' }),
      mkSyntheticJournalTurn(1, 'X', { unrecordedFailure: true, turnItemIds: ['turn-fx'] }),
      mkSyntheticJournalTurn(2, 'X', { assistText: 'Success reply.' }),
      mkSyntheticJournalTurn(3, 'Keep C', { assistText: 'C reply.' })
    ],
    [
      mkSyntheticTranscriptTurn(0, 'A', 'A reply.'),
      mkSyntheticTranscriptTurn(1, 'X'),
      mkSyntheticTranscriptTurn(2, 'Keep C', 'C reply.')
    ]
  )
  expect(anchoredLaterNative.matchedPrefix).toBe(3)
  expect(anchoredLaterNative.journalTurns.map((turn) => turn.userItemId)).toEqual([
    'orca:0',
    'orca:2',
    'orca:3'
  ])

  const unanchoredLaterRewind = matchAntigravityTranscript(
    [
      mkSyntheticJournalTurn(0, 'A', { assistText: 'A reply.' }),
      mkSyntheticJournalTurn(1, 'X', { unrecordedFailure: true, turnItemIds: ['turn-fx'] }),
      mkSyntheticJournalTurn(2, 'X', { assistText: 'Success reply.' }),
      mkSyntheticJournalTurn(3, 'Keep C', { assistText: 'Old C reply.' })
    ],
    [
      mkSyntheticTranscriptTurn(0, 'A', 'A reply.'),
      mkSyntheticTranscriptTurn(1, 'X'),
      mkSyntheticTranscriptTurn(2, 'Keep C', 'New C reply.')
    ]
  )
  expect(unanchoredLaterRewind.matchedPrefix).toBe(2)
  expect(unanchoredLaterRewind.journalTurns.map((turn) => turn.userItemId)).toEqual([
    'orca:0',
    'orca:1',
    'orca:2',
    'orca:3'
  ])

  const contiguousFailuresWithRewind = matchAntigravityTranscript(
    [
      mkSyntheticJournalTurn(0, 'A', { assistText: 'A reply.' }),
      mkSyntheticJournalTurn(1, 'X', { unrecordedFailure: true, turnItemIds: ['turn-fx'] }),
      mkSyntheticJournalTurn(2, 'Y', { unrecordedFailure: true, turnItemIds: ['turn-fy'] }),
      mkSyntheticJournalTurn(3, 'Rewound', { assistText: 'C reply.' })
    ],
    [
      mkSyntheticTranscriptTurn(0, 'A', 'A reply.'),
      mkSyntheticTranscriptTurn(1, 'X', 'X reply.'),
      mkSyntheticTranscriptTurn(2, 'Y', 'Y reply.')
    ]
  )
  expect(contiguousFailuresWithRewind.matchedPrefix).toBe(1)
  expect(contiguousFailuresWithRewind.journalTurns.map((turn) => turn.userItemId)).toEqual([
    'orca:0',
    'orca:3'
  ])
  expect([...(contiguousFailuresWithRewind.preservedTurnItemIds ?? [])]).toEqual([
    'turn-fx',
    'turn-fy'
  ])

  const contiguousFailuresAfterOmitted = matchAntigravityTranscript(
    [
      mkSyntheticJournalTurn(0, 'A', { assistText: 'A reply.' }),
      mkSyntheticJournalTurn(1, 'Fail0', { unrecordedFailure: true, turnItemIds: ['turn-f0'] }),
      mkSyntheticJournalTurn(2, 'Succ', { assistText: 'S reply.' }),
      mkSyntheticJournalTurn(3, 'X', { unrecordedFailure: true, turnItemIds: ['turn-fx'] }),
      mkSyntheticJournalTurn(4, 'X', { unrecordedFailure: true, turnItemIds: ['turn-fx2'] }),
      mkSyntheticJournalTurn(5, 'Rewound', { assistText: 'C reply.' })
    ],
    [
      mkSyntheticTranscriptTurn(0, 'A', 'A reply.'),
      mkSyntheticTranscriptTurn(1, 'Succ', 'S reply.'),
      mkSyntheticTranscriptTurn(2, 'X', 'X reply 1.'),
      mkSyntheticTranscriptTurn(3, 'X', 'X reply 2.')
    ]
  )
  expect(contiguousFailuresAfterOmitted.matchedPrefix).toBe(2)
  expect(contiguousFailuresAfterOmitted.journalTurns.map((turn) => turn.userItemId)).toEqual([
    'orca:0',
    'orca:2',
    'orca:5'
  ])
  expect([...(contiguousFailuresAfterOmitted.preservedTurnItemIds ?? [])]).toEqual([
    'turn-f0',
    'turn-fx',
    'turn-fx2'
  ])
})

it('preserves unconfirmed skipped-tail rewinds and same-prompt anchored later retries', () => {
  const j = mkSyntheticJournalTurn
  const t = mkSyntheticTranscriptTurn
  const f = (i: number, s: string, id: string) =>
    j(i, s, { unrecordedFailure: true, turnItemIds: [id] })
  const ids = (r: ReturnType<typeof matchAntigravityTranscript>) =>
    r.journalTurns.map((x) => x.userItemId)

  const t1 = [t(0, 'A'), t(1, 'Z'), t(2, 'Keep C', 'C reply.')]
  const r1 = matchAntigravityTranscript(
    [j(0, 'A'), f(1, 'Fail', 'tf'), j(2, 'B'), j(3, 'Keep C', { assistText: 'C reply.' })],
    t1
  )
  expect(r1.matchedPrefix).toBe(1)
  expectUnconfirmedRewind(r1, t1)

  const r2 = matchAntigravityTranscript(
    [
      j(0, 'A'),
      f(1, 'F1', 'tf1'),
      f(2, 'F2', 'tf2'),
      j(3, 'B'),
      j(4, 'Keep C', { assistText: 'C reply.' })
    ],
    t1
  )
  expect(r2.matchedPrefix).toBe(1)
  expectUnconfirmedRewind(r2, t1)

  const t2 = [t(0, 'A'), t(1, 'Z'), t(2, 'W'), t(3, 'Keep C', 'C reply.')]
  const r3 = matchAntigravityTranscript(
    [
      j(0, 'A'),
      f(1, 'F1', 'tf1'),
      f(2, 'F2', 'tf2'),
      j(3, 'B'),
      j(4, 'Keep C', { assistText: 'C reply.' })
    ],
    t2
  )
  expect(r3.matchedPrefix).toBe(1)
  expectUnconfirmedRewind(r3, t2)

  const anchored = matchAntigravityTranscript(
    [
      j(0, 'A', { assistText: 'A reply.' }),
      f(1, 'X', 'tfx'),
      j(2, 'X', { assistText: 'Reply 1.' }),
      j(3, 'X', { assistText: 'Reply 2.' })
    ],
    [t(0, 'A', 'A reply.'), t(1, 'X'), t(2, 'X', 'Reply 2.')]
  )
  expect(anchored.matchedPrefix).toBe(3)
  expect(ids(anchored)).toEqual(['orca:0', 'orca:2', 'orca:3'])

  const rewound = matchAntigravityTranscript(
    [
      j(0, 'A', { assistText: 'A reply.' }),
      f(1, 'X', 'tfx'),
      j(2, 'X', { assistText: 'Reply 1.' }),
      j(3, 'X', { assistText: 'Reply 2.' })
    ],
    [t(0, 'A', 'A reply.'), t(1, 'X'), t(2, 'X', 'Reply 1.')]
  )
  expect(rewound.matchedPrefix).toBe(3)
  expect(ids(rewound)).toEqual(['orca:0', 'orca:1', 'orca:2', 'orca:3'])
})

it('prefers shorter partial failure skips when disambiguated and preserves intervening omitted failure IDs', () => {
  const j = mkSyntheticJournalTurn
  const t = mkSyntheticTranscriptTurn
  const f = (i: number, s: string, id: string) =>
    j(i, s, { unrecordedFailure: true, turnItemIds: [id] })
  const ids = (r: ReturnType<typeof matchAntigravityTranscript>) =>
    r.journalTurns.map((x) => x.userItemId)

  const positivePartial = matchAntigravityTranscript(
    [
      j(0, 'A', { assistText: 'A reply.' }),
      f(1, 'X', 'turn-fx'),
      j(2, 'X', { assistText: 'Orig reply.' }),
      j(3, 'Rewound', { assistText: 'C reply.' })
    ],
    [t(0, 'A', 'A reply.'), t(1, 'X', 'Orig reply.'), t(2, 'X', 'New reply.')]
  )
  expect(positivePartial.matchedPrefix).toBe(2)
  expect(ids(positivePartial)).toEqual(['orca:0', 'orca:2', 'orca:3'])
  expect([...(positivePartial.preservedTurnItemIds ?? [])]).toEqual(['turn-fx'])

  const reversePartialControl = matchAntigravityTranscript(
    [
      j(0, 'A', { assistText: 'A reply.' }),
      f(1, 'X', 'turn-fx'),
      j(2, 'X', { assistText: 'Orig reply.' }),
      j(3, 'Rewound', { assistText: 'C reply.' })
    ],
    [t(0, 'A', 'A reply.'), t(1, 'X', 'Other reply.'), t(2, 'X', 'Orig reply.')]
  )
  expect(reversePartialControl.matchedPrefix).toBe(3)
  expect(ids(reversePartialControl)).toEqual(['orca:0', 'orca:1', 'orca:2', 'orca:3'])

  const multiFailPartial = matchAntigravityTranscript(
    [
      j(0, 'A', { assistText: 'A reply.' }),
      f(1, 'X', 'turn-fx1'),
      f(2, 'X', 'turn-fx2'),
      j(3, 'X', { assistText: 'Orig reply.' }),
      j(4, 'Rewound', { assistText: 'C reply.' })
    ],
    [t(0, 'A', 'A reply.'), t(1, 'X', 'Orig reply.'), t(2, 'X', 'New 1.'), t(3, 'X', 'New 2.')]
  )
  expect(multiFailPartial.matchedPrefix).toBe(2)
  expect(ids(multiFailPartial)).toEqual(['orca:0', 'orca:3', 'orca:4'])
  expect([...(multiFailPartial.preservedTurnItemIds ?? [])].sort()).toEqual([
    'turn-fx1',
    'turn-fx2'
  ])

  const interveningOmittedIds = matchAntigravityTranscript(
    [
      j(0, 'A', { assistText: 'A reply.' }),
      f(1, 'X', 'turn-fx'),
      f(2, 'Q', 'turn-fq'),
      f(3, 'Y', 'turn-fy'),
      j(4, 'Rewound', { assistText: 'C reply.' })
    ],
    [t(0, 'A', 'A reply.'), t(1, 'X', 'X reply.'), t(2, 'Y', 'Y reply.')]
  )
  expect(interveningOmittedIds.matchedPrefix).toBe(1)
  expect(ids(interveningOmittedIds)).toEqual(['orca:0', 'orca:4'])
  expect([...(interveningOmittedIds.preservedTurnItemIds ?? [])].sort()).toEqual([
    'turn-fq',
    'turn-fx',
    'turn-fy'
  ])

  const trailingFailAfterCleanBest = matchAntigravityTranscript(
    [
      j(0, 'A', { assistText: 'A reply.' }),
      f(1, 'X', 'turn-fx1'),
      j(2, 'X', { assistText: 'Orig reply.' }),
      f(3, 'X', 'turn-fx2'),
      j(4, 'Rewound', { assistText: 'C reply.' })
    ],
    [t(0, 'A', 'A reply.'), t(1, 'X', 'Orig reply.'), t(2, 'X', 'New reply.')]
  )
  expect(trailingFailAfterCleanBest.matchedPrefix).toBe(2)
  expect(ids(trailingFailAfterCleanBest)).toEqual(['orca:0', 'orca:2', 'orca:4'])
  expect([...(trailingFailAfterCleanBest.preservedTurnItemIds ?? [])].sort()).toEqual([
    'turn-fx1',
    'turn-fx2'
  ])
})

it('keeps budget cooldown when budget fallbacks would pair an output-less failure with a replied turn', () => {
  const failures = Array.from({ length: 256 }, (_, i) =>
    mkSyntheticJournalTurn(i, 'X', { unrecordedFailure: true, turnItemIds: [`f-${i}`] })
  )

  const singleReplied = matchAntigravityTranscript(failures, [
    mkSyntheticTranscriptTurn(0, 'X', 'CLI reply.')
  ])
  expect(singleReplied.alignmentBudgetExceeded).toBe(true)

  const allReplied = matchAntigravityTranscript(
    failures,
    Array.from({ length: 256 }, (_, i) => mkSyntheticTranscriptTurn(i, 'X', `CLI reply ${i}.`))
  )
  expect(allReplied.alignmentBudgetExceeded).toBe(true)

  const promptOnly = matchAntigravityTranscript(failures, [mkSyntheticTranscriptTurn(0, 'X')])
  expect(promptOnly.alignmentBudgetExceeded).toBeUndefined()
  expect(promptOnly.matchedPrefix).toBe(1)
  expect(promptOnly.journalTurns.map((turn) => turn.userItemId)).toEqual(['orca:0'])
})

it('rejects unanchored dirty matches produced via reply-discrepancy unskipping unless anchored later', () => {
  const j = mkSyntheticJournalTurn
  const t = mkSyntheticTranscriptTurn
  const f = (i: number, s: string, id: string) =>
    j(i, s, { unrecordedFailure: true, turnItemIds: [id] })
  const ids = (r: ReturnType<typeof matchAntigravityTranscript>) =>
    r.journalTurns.map((x) => x.userItemId)

  const replyGuardTranscript = [t(0, 'A', 'A reply.'), t(1, 'X', 'Ext X reply.'), t(2, 'Y')]
  const unanchoredReplyGuard = matchAntigravityTranscript(
    [
      j(0, 'A', { assistText: 'A reply.' }),
      f(1, 'X', 'turn-fx'),
      f(2, 'Y', 'turn-fy'),
      j(3, 'Y', { assistText: 'Y reply 1.' })
    ],
    replyGuardTranscript
  )
  expect(unanchoredReplyGuard.matchedPrefix).toBe(1)
  expectUnconfirmedRewind(unanchoredReplyGuard, replyGuardTranscript)

  const unanchoredFullTranscript = [
    t(0, 'A', 'A reply.'),
    t(1, 'X', 'Ext X reply.'),
    t(2, 'Y'),
    t(3, 'Y', 'Y reply 2.')
  ]
  const unanchoredFull = matchAntigravityTranscript(
    [
      j(0, 'A', { assistText: 'A reply.' }),
      f(1, 'X', 'turn-fx'),
      f(2, 'Y', 'turn-fy'),
      j(3, 'Y', { assistText: 'Y reply 1.' })
    ],
    unanchoredFullTranscript
  )
  expect(unanchoredFull.matchedPrefix).toBe(1)
  expectUnconfirmedRewind(unanchoredFull, unanchoredFullTranscript)

  const anchoredFull = matchAntigravityTranscript(
    [
      j(0, 'A', { assistText: 'A reply.' }),
      f(1, 'X', 'turn-fx'),
      f(2, 'Y', 'turn-fy'),
      j(3, 'Y', { assistText: 'Y reply 1.' })
    ],
    [t(0, 'A', 'A reply.'), t(1, 'X', 'Ext X reply.'), t(2, 'Y'), t(3, 'Y', 'Y reply 1.')]
  )
  expect(anchoredFull.matchedPrefix).toBe(4)
  expect(ids(anchoredFull)).toEqual(['orca:0', 'orca:1', 'orca:2', 'orca:3'])
})
