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

it('handles partial alignment, unconfirmed rewinds, post-rewind failures, and locked-prefix overflow', () => {
  const multiFail = matchAntigravityTranscript(
    [
      mkSyntheticJournalTurn(0, 'A'),
      mkSyntheticJournalTurn(1, 'F1', { unrecordedFailure: true, turnItemIds: ['turn-f1'] }),
      mkSyntheticJournalTurn(2, 'F2', { unrecordedFailure: true, turnItemIds: ['turn-f2'] }),
      mkSyntheticJournalTurn(3, 'B')
    ],
    [mkSyntheticTranscriptTurn(0, 'A')]
  )
  expect(multiFail.matchedPrefix).toBe(1)
  expect(multiFail.journalTurns.map((turn) => turn.userItemId)).toEqual(['orca:0', 'orca:3'])
  expect([...(multiFail.preservedTurnItemIds ?? [])].sort()).toEqual(['turn-f1', 'turn-f2'])

  const sharedPromptJournal = [
    mkSyntheticJournalTurn(0, 'A'),
    mkSyntheticJournalTurn(1, 'X', { unrecordedFailure: true, turnItemIds: ['turn-fx'] }),
    mkSyntheticJournalTurn(2, 'X'),
    mkSyntheticJournalTurn(3, 'Y')
  ]
  const sharedConfirmed = matchAntigravityTranscript(sharedPromptJournal, [
    mkSyntheticTranscriptTurn(0, 'A'),
    mkSyntheticTranscriptTurn(1, 'X')
  ])
  expect(sharedConfirmed.matchedPrefix).toBe(2)
  expect(sharedConfirmed.journalTurns.map((turn) => turn.userItemId)).toEqual([
    'orca:0',
    'orca:2',
    'orca:3'
  ])
  expect([...(sharedConfirmed.preservedTurnItemIds ?? [])]).toEqual(['turn-fx'])

  const sharedUnconfirmedTranscript = [
    mkSyntheticTranscriptTurn(0, 'A'),
    mkSyntheticTranscriptTurn(1, 'X'),
    mkSyntheticTranscriptTurn(2, 'Z'),
    mkSyntheticTranscriptTurn(3, 'Y')
  ]
  const sharedUnconfirmed = matchAntigravityTranscript(
    sharedPromptJournal,
    sharedUnconfirmedTranscript
  )
  expect(sharedUnconfirmed.matchedPrefix).toBe(2)
  expect(sharedUnconfirmed.journalTurns.map((turn) => turn.userItemId)).toEqual([
    'orca:0',
    'orca:1',
    'orca:2',
    'orca:3'
  ])
  expectUnconfirmedRewind(sharedUnconfirmed, sharedUnconfirmedTranscript)

  const postRewindFailure = matchAntigravityTranscript(
    [
      mkSyntheticJournalTurn(0, 'A'),
      mkSyntheticJournalTurn(1, 'B'),
      mkSyntheticJournalTurn(2, 'F', { unrecordedFailure: true, turnItemIds: ['turn-f'] }),
      mkSyntheticJournalTurn(3, 'C')
    ],
    [mkSyntheticTranscriptTurn(0, 'A')]
  )
  expect(postRewindFailure.matchedPrefix).toBe(1)
  expect(postRewindFailure.journalTurns[1]?.userItemId).toBe('orca:1')
  expect(postRewindFailure.preservedTurnItemIds).toBeUndefined()

  const lockedOverflowJournal: AntigravityJournalTurn[] = [mkSyntheticJournalTurn(0, 'A')]
  for (let i = 1; i <= 256; i++) {
    lockedOverflowJournal.push(
      mkSyntheticJournalTurn(i, `Retry ${i}`, {
        unrecordedFailure: true,
        turnItemIds: [`turn-f-${i}`]
      })
    )
  }
  lockedOverflowJournal.push(mkSyntheticJournalTurn(257, 'B'))
  const lockedOverflow = matchAntigravityTranscript(lockedOverflowJournal, [
    mkSyntheticTranscriptTurn(0, 'A')
  ])
  expect(lockedOverflow.alignmentBudgetExceeded).toBeUndefined()
  expect(lockedOverflow.matchedPrefix).toBe(1)
  expect(lockedOverflow.journalTurns.map((turn) => turn.userItemId)).toEqual(['orca:0', 'orca:257'])
  expect(lockedOverflow.preservedTurnItemIds?.size).toBe(256)

  const ambiguousOverflowJournal: AntigravityJournalTurn[] = []
  const ambiguousOverflowTranscript: AntigravityTranscriptTurn[] = []
  for (let i = 0; i < 256; i++) {
    ambiguousOverflowJournal.push(mkSyntheticJournalTurn(i, 'X', { unrecordedFailure: true }))
    ambiguousOverflowTranscript.push(mkSyntheticTranscriptTurn(i, 'X'))
  }
  ambiguousOverflowJournal.push(mkSyntheticJournalTurn(256, 'X'))
  const ambiguousOverflow = matchAntigravityTranscript(
    ambiguousOverflowJournal,
    ambiguousOverflowTranscript
  )
  expect(ambiguousOverflow.alignmentBudgetExceeded).toBe(true)

  const multiSkipUnconfirmedTranscript = [
    mkSyntheticTranscriptTurn(0, 'A'),
    mkSyntheticTranscriptTurn(1, 'B0'),
    mkSyntheticTranscriptTurn(2, 'B'),
    mkSyntheticTranscriptTurn(3, 'B'),
    mkSyntheticTranscriptTurn(4, 'C')
  ]
  const multiSkipUnconfirmed = matchAntigravityTranscript(
    [
      mkSyntheticJournalTurn(0, 'A'),
      mkSyntheticJournalTurn(1, 'F0', { unrecordedFailure: true, turnItemIds: ['turn-f0'] }),
      mkSyntheticJournalTurn(2, 'B0'),
      mkSyntheticJournalTurn(3, 'Old', { unrecordedFailure: true, turnItemIds: ['turn-old'] }),
      mkSyntheticJournalTurn(4, 'B'),
      mkSyntheticJournalTurn(5, 'C')
    ],
    multiSkipUnconfirmedTranscript
  )
  expect(multiSkipUnconfirmed.matchedPrefix).toBe(2)
  expect(multiSkipUnconfirmed.journalTurns.map((turn) => turn.userItemId)).toEqual([
    'orca:0',
    'orca:2',
    'orca:3',
    'orca:4',
    'orca:5'
  ])
  expectUnconfirmedRewind(multiSkipUnconfirmed, multiSkipUnconfirmedTranscript)

  const deletedBoundaryAlignedTranscript = [
    mkSyntheticTranscriptTurn(0, 'A'),
    mkSyntheticTranscriptTurn(1, 'B'),
    mkSyntheticTranscriptTurn(2, 'B'),
    mkSyntheticTranscriptTurn(3, 'Z'),
    mkSyntheticTranscriptTurn(4, 'C')
  ]
  const deletedBoundaryAligned = matchAntigravityTranscript(
    [
      mkSyntheticJournalTurn(0, 'A'),
      mkSyntheticJournalTurn(1, 'Old', { unrecordedFailure: true, turnItemIds: ['turn-old'] }),
      mkSyntheticJournalTurn(2, 'B'),
      mkSyntheticJournalTurn(3, 'B'),
      mkSyntheticJournalTurn(4, 'C'),
      mkSyntheticJournalTurn(5, 'D')
    ],
    deletedBoundaryAlignedTranscript
  )
  expect(deletedBoundaryAligned.matchedPrefix).toBe(1)
  expectUnconfirmedRewind(deletedBoundaryAligned, deletedBoundaryAlignedTranscript)

  const multiSkipReimportTranscript = [
    mkSyntheticTranscriptTurn(0, 'A'),
    mkSyntheticTranscriptTurn(1, 'B0'),
    mkSyntheticTranscriptTurn(2, 'Repeat'),
    mkSyntheticTranscriptTurn(3, 'Repeat')
  ]
  const multiSkipReimport = matchAntigravityTranscript(
    [
      mkSyntheticJournalTurn(0, 'A'),
      mkSyntheticJournalTurn(1, 'F0', { unrecordedFailure: true, turnItemIds: ['turn-f0'] }),
      mkSyntheticJournalTurn(2, 'B0'),
      mkSyntheticJournalTurn(3, 'Old', { unrecordedFailure: true, turnItemIds: ['turn-old'] }),
      mkSyntheticJournalTurn(4, 'Repeat')
    ],
    multiSkipReimportTranscript
  )
  expect(multiSkipReimport.matchedPrefix).toBe(2)
  expect(multiSkipReimport.journalTurns.map((turn) => turn.userItemId)).toEqual([
    'orca:0',
    'orca:2',
    'orca:3',
    'orca:4'
  ])
  expectUnconfirmedRewind(multiSkipReimport, multiSkipReimportTranscript)

  const partialReimportTranscript = [
    mkSyntheticTranscriptTurn(0, 'A'),
    mkSyntheticTranscriptTurn(1, 'Repeat'),
    mkSyntheticTranscriptTurn(2, 'Repeat')
  ]
  const partialReimport = matchAntigravityTranscript(
    [
      mkSyntheticJournalTurn(0, 'A'),
      mkSyntheticJournalTurn(1, 'Old', { unrecordedFailure: true, turnItemIds: ['turn-old'] }),
      mkSyntheticJournalTurn(2, 'Repeat'),
      mkSyntheticJournalTurn(3, 'Rewound')
    ],
    partialReimportTranscript
  )
  expect(partialReimport.matchedPrefix).toBe(1)
  expect(partialReimport.journalTurns.map((turn) => turn.userItemId)).toEqual([
    'orca:0',
    'orca:1',
    'orca:2',
    'orca:3'
  ])
  expectUnconfirmedRewind(partialReimport, partialReimportTranscript)

  const externalAfterFailure = matchAntigravityTranscript(
    [
      mkSyntheticJournalTurn(0, 'A'),
      mkSyntheticJournalTurn(1, 'Old', { unrecordedFailure: true, turnItemIds: ['turn-old'] }),
      mkSyntheticJournalTurn(2, 'Step 1')
    ],
    [
      mkSyntheticTranscriptTurn(0, 'A'),
      mkSyntheticTranscriptTurn(1, 'Step 1'),
      mkSyntheticTranscriptTurn(2, 'Step 2')
    ]
  )
  expect(externalAfterFailure.matchedPrefix).toBe(2)
  expect(externalAfterFailure.journalTurns.map((turn) => turn.userItemId)).toEqual([
    'orca:0',
    'orca:2'
  ])
})

it('disambiguates same-prompt continuations via explicit assistant digests while keeping deletion and ambiguity guards', () => {
  const positiveContinuation = matchAntigravityTranscript(
    [
      mkSyntheticJournalTurn(0, 'A', { assistText: 'A reply.' }),
      mkSyntheticJournalTurn(1, 'Old', { unrecordedFailure: true, turnItemIds: ['turn-old'] }),
      mkSyntheticJournalTurn(2, 'Repeat', { assistText: 'B reply.' })
    ],
    [
      mkSyntheticTranscriptTurn(0, 'A', 'A reply.'),
      mkSyntheticTranscriptTurn(1, 'Repeat', 'B reply.'),
      mkSyntheticTranscriptTurn(2, 'Repeat', 'New reply.')
    ]
  )
  expect(positiveContinuation.matchedPrefix).toBe(2)
  expect(positiveContinuation.journalTurns.map((turn) => turn.userItemId)).toEqual([
    'orca:0',
    'orca:2'
  ])

  const positivePartialReplace = matchAntigravityTranscript(
    [
      mkSyntheticJournalTurn(0, 'A', { assistText: 'A reply.' }),
      mkSyntheticJournalTurn(1, 'Old', { unrecordedFailure: true, turnItemIds: ['turn-old'] }),
      mkSyntheticJournalTurn(2, 'Repeat', { assistText: 'B reply.' }),
      mkSyntheticJournalTurn(3, 'Rewound', { assistText: 'C reply.' })
    ],
    [
      mkSyntheticTranscriptTurn(0, 'A', 'A reply.'),
      mkSyntheticTranscriptTurn(1, 'Repeat', 'B reply.'),
      mkSyntheticTranscriptTurn(2, 'Repeat', 'New reply.')
    ]
  )
  expect(positivePartialReplace.matchedPrefix).toBe(2)
  expect(positivePartialReplace.journalTurns.map((turn) => turn.userItemId)).toEqual([
    'orca:0',
    'orca:2',
    'orca:3'
  ])
  expect([...(positivePartialReplace.preservedTurnItemIds ?? [])]).toEqual(['turn-old'])

  const deletedTurnStillAlignedTranscript = [
    mkSyntheticTranscriptTurn(0, 'A', 'A reply.'),
    mkSyntheticTranscriptTurn(1, 'Repeat', 'B reply.'),
    mkSyntheticTranscriptTurn(2, 'Repeat', 'New reply.'),
    mkSyntheticTranscriptTurn(3, 'Keep C', 'C reply.')
  ]
  const deletedTurnStillAligned = matchAntigravityTranscript(
    [
      mkSyntheticJournalTurn(0, 'A', { assistText: 'A reply.' }),
      mkSyntheticJournalTurn(1, 'Old', { unrecordedFailure: true, turnItemIds: ['turn-old'] }),
      mkSyntheticJournalTurn(2, 'Repeat', { assistText: 'B reply.' }),
      mkSyntheticJournalTurn(3, 'Keep C', { assistText: 'C reply.' })
    ],
    deletedTurnStillAlignedTranscript
  )
  expect(deletedTurnStillAligned.matchedPrefix).toBe(1)
  expectUnconfirmedRewind(deletedTurnStillAligned, deletedTurnStillAlignedTranscript)

  const identicalRepliesTranscript = [
    mkSyntheticTranscriptTurn(0, 'A', 'A reply.'),
    mkSyntheticTranscriptTurn(1, 'Repeat', 'Same'),
    mkSyntheticTranscriptTurn(2, 'Repeat', 'Same')
  ]
  const identicalReplies = matchAntigravityTranscript(
    [
      mkSyntheticJournalTurn(0, 'A', { assistText: 'A reply.' }),
      mkSyntheticJournalTurn(1, 'Old', { unrecordedFailure: true, turnItemIds: ['turn-old'] }),
      mkSyntheticJournalTurn(2, 'Repeat', { assistText: 'Same' })
    ],
    identicalRepliesTranscript
  )
  expect(identicalReplies.matchedPrefix).toBe(1)
  expectUnconfirmedRewind(identicalReplies, identicalRepliesTranscript)

  const missingAssistantTranscript = [
    mkSyntheticTranscriptTurn(0, 'A'),
    mkSyntheticTranscriptTurn(1, 'Repeat', 'B reply.'),
    mkSyntheticTranscriptTurn(2, 'Repeat', 'New reply.')
  ]
  const missingAssistant = matchAntigravityTranscript(
    [
      mkSyntheticJournalTurn(0, 'A'),
      mkSyntheticJournalTurn(1, 'Old', { unrecordedFailure: true, turnItemIds: ['turn-old'] }),
      mkSyntheticJournalTurn(2, 'Repeat')
    ],
    missingAssistantTranscript
  )
  expect(missingAssistant.matchedPrefix).toBe(1)
  expectUnconfirmedRewind(missingAssistant, missingAssistantTranscript)

  const candidateMissingFullTranscript = [
    mkSyntheticTranscriptTurn(0, 'A', 'A reply.'),
    mkSyntheticTranscriptTurn(1, 'Repeat', 'B reply.'),
    mkSyntheticTranscriptTurn(2, 'Repeat')
  ]
  const candidateMissingFull = matchAntigravityTranscript(
    [
      mkSyntheticJournalTurn(0, 'A', { assistText: 'A reply.' }),
      mkSyntheticJournalTurn(1, 'Old', { unrecordedFailure: true, turnItemIds: ['turn-old'] }),
      mkSyntheticJournalTurn(2, 'Repeat', { assistText: 'B reply.' })
    ],
    candidateMissingFullTranscript
  )
  expect(candidateMissingFull.matchedPrefix).toBe(1)
  expectUnconfirmedRewind(candidateMissingFull, candidateMissingFullTranscript)

  const candidateMissingPartialTranscript = [
    mkSyntheticTranscriptTurn(0, 'A', 'A reply.'),
    mkSyntheticTranscriptTurn(1, 'Repeat', 'B reply.'),
    mkSyntheticTranscriptTurn(2, 'Repeat')
  ]
  const candidateMissingPartial = matchAntigravityTranscript(
    [
      mkSyntheticJournalTurn(0, 'A', { assistText: 'A reply.' }),
      mkSyntheticJournalTurn(1, 'Old', { unrecordedFailure: true, turnItemIds: ['turn-old'] }),
      mkSyntheticJournalTurn(2, 'Repeat', { assistText: 'B reply.' }),
      mkSyntheticJournalTurn(3, 'Rewound', { assistText: 'C reply.' })
    ],
    candidateMissingPartialTranscript
  )
  expect(candidateMissingPartial.matchedPrefix).toBe(1)
  expectUnconfirmedRewind(candidateMissingPartial, candidateMissingPartialTranscript)

  const candidateNullDigestTranscript = [
    mkSyntheticTranscriptTurn(0, 'A', 'A reply.'),
    mkSyntheticTranscriptTurn(1, 'Repeat', 'B reply.'),
    { ...mkSyntheticTranscriptTurn(2, 'Repeat'), hasAssistText: true }
  ]
  const candidateNullDigest = matchAntigravityTranscript(
    [
      mkSyntheticJournalTurn(0, 'A', { assistText: 'A reply.' }),
      mkSyntheticJournalTurn(1, 'Old', { unrecordedFailure: true, turnItemIds: ['turn-old'] }),
      mkSyntheticJournalTurn(2, 'Repeat', { assistText: 'B reply.' }),
      mkSyntheticJournalTurn(3, 'Rewound', { assistText: 'C reply.' })
    ],
    candidateNullDigestTranscript
  )
  expect(candidateNullDigest.matchedPrefix).toBe(1)
  expectUnconfirmedRewind(candidateNullDigest, candidateNullDigestTranscript)
})
