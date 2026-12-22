import { expect, it } from 'vitest'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { JournalPromptDeliveredInput } from '../../agent-session-journal/journal-store-contracts'
import type { StructuredAgentSessionAdapter } from '../providers/structured-agent-session-adapter'
import { performPrompt } from './structured-agent-session-turns-prompt'
import type { AgentSessionTurnContext } from './structured-agent-session-turns'

const itemId = agentJournalItemKey({ provider: 'claude', sessionId: 's', uuid: 'ask' })
const card: AgentJournalRenderItem = {
  itemId,
  revision: 1,
  sequence: 1,
  observedAt: 1,
  turnScope: { kind: 'turn', turnItemId: 'turn-item' },
  body: {
    kind: 'question',
    question: 'Which branch?',
    options: [{ id: 'main', label: 'main' }],
    resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
  }
}

function answering(
  answerPrompt: StructuredAgentSessionAdapter['answerPrompt'],
  markFailure?: Error
) {
  const marks: JournalPromptDeliveredInput[] = []
  const statuses: string[] = []
  const warnings: string[] = []
  const live = { activeTurn: { turnId: 't', item: { itemId: 'turn-item' } }, working: true }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: answering reads only these fields; the rest of the context is never touched here.
  const ctx = {
    sessionId: 's',
    fence: 1,
    resolvedBy: 'client',
    now: () => 2,
    logger: {
      warn: (message: string) => warnings.push(message),
      error: (message: string) => warnings.push(message)
    },
    readWork: async (read: { kind: string }) => (read.kind === 'item' ? { current: true } : live),
    adapter: { answerPrompt },
    journal: {
      reads: { item: async () => card },
      mutatePrompt: async () => ({ itemId, revision: 2, cursor: null }),
      appendItem: async (identity: { clientMessageId: string }) => {
        statuses.push(identity.clientMessageId)
      },
      markPromptsDelivered: async (input: JournalPromptDeliveredInput) => {
        if (markFailure) {
          throw markFailure
        }
        marks.push(input)
      }
    }
  } as unknown as AgentSessionTurnContext
  return {
    marks,
    statuses,
    warnings,
    answer: () =>
      performPrompt(ctx, { itemId, expectedRevision: 1, kind: 'question', optionId: 'main' })
  }
}

it('marks the answers the agent was handed, after the answer is saved', async () => {
  const { marks, answer } = answering(async (input) => {
    await input.commit()
    input.handedOff?.([itemId, 'sibling'])
  })
  expect((await answer()).ok).toBe(true)
  expect(marks.map((mark) => mark.delivered)).toEqual([[itemId, 'sibling']])
})

it('leaves an answer held for other questions unmarked', async () => {
  const { marks, answer } = answering(async (input) => {
    await input.commit()
  })
  expect((await answer()).ok).toBe(true)
  expect(marks).toEqual([])
})

it('reports a handoff that failed after the save as unconfirmed, never delivered', async () => {
  const { marks, statuses, answer } = answering(async (input) => {
    await input.commit()
    throw new Error('codex app-server could not take the answer')
  })
  expect((await answer()).ok).toBe(true)
  expect(marks).toEqual([])
  expect(statuses).toEqual([`${itemId}#delivery`])
})

it('keeps a saved, handed-off answer when its delivered mark cannot be written', async () => {
  const { marks, statuses, warnings, answer } = answering(async (input) => {
    await input.commit()
    input.handedOff?.([itemId])
  }, new Error('journal_stale_fence'))
  expect(await answer()).toEqual({
    ok: true,
    value: { itemId, revision: 2, resolution: expect.objectContaining({ state: 'resolved' }) }
  })
  expect(marks).toEqual([])
  expect(statuses).toEqual([])
  expect(warnings).toEqual(['marking answers delivered failed'])
})

it('answers a retry of a saved pick with its note, but not a retry that changes the note', async () => {
  const saved = (note: string): AgentJournalRenderItem => ({
    ...card,
    body: {
      kind: 'question',
      question: 'Which branch?',
      options: [{ id: 'main', label: 'main' }],
      freeTextQuestionId: 'q1',
      resolution: {
        state: 'resolved',
        selectedOptionId: 'main',
        resolvedBy: 'client',
        resolvedAt: 1,
        answers: [{ questionId: 'q1', optionIds: ['main'], other: note }]
      }
    }
  })
  const retry = (storedNote: string, sentNote: string) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the retry path reads only these fields.
    const ctx = {
      sessionId: 's',
      fence: 1,
      resolvedBy: 'client',
      now: () => 2,
      logger: { warn: () => {}, error: () => {} },
      readWork: async () => ({ current: true }),
      journal: { reads: { item: async () => saved(storedNote) } }
    } as unknown as AgentSessionTurnContext
    return performPrompt(ctx, {
      itemId,
      expectedRevision: 1,
      kind: 'question',
      answers: [{ questionId: 'q1', optionIds: ['main'], other: sentNote }]
    })
  }
  expect((await retry('wider', 'wider')).ok).toBe(true)
  expect((await retry('wider', 'narrower')).ok).toBe(false)
})

it('answers a retry of a pick saved before answers were kept, but not one that adds a note', async () => {
  const saved: AgentJournalRenderItem = {
    ...card,
    body: {
      kind: 'question',
      question: 'Which branch?',
      options: [{ id: 'main', label: 'main' }],
      freeTextQuestionId: 'q1',
      resolution: {
        state: 'resolved',
        selectedOptionId: 'main',
        resolvedBy: 'client',
        resolvedAt: 1
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the retry path reads only these fields.
  const ctx = {
    sessionId: 's',
    fence: 1,
    resolvedBy: 'client',
    now: () => 2,
    logger: { warn: () => {}, error: () => {} },
    readWork: async () => ({ current: true }),
    journal: { reads: { item: async () => saved } }
  } as unknown as AgentSessionTurnContext
  const retry = { itemId, expectedRevision: 1, kind: 'question' as const }
  expect((await performPrompt(ctx, { ...retry, optionId: 'main' })).ok).toBe(true)
  const noted = [{ questionId: 'q1', optionIds: ['main'], other: 'wider' }]
  expect((await performPrompt(ctx, { ...retry, answers: noted })).ok).toBe(false)
})

it('answers a retry of typed words saved before answers were kept, spaces and all', async () => {
  const saved: AgentJournalRenderItem = {
    ...card,
    body: {
      kind: 'question',
      question: 'Which branch?',
      options: [{ id: 'main', label: 'main' }],
      freeTextQuestionId: 'q1',
      resolution: {
        state: 'resolved',
        selectedOptionId: 'q1:wider',
        resolvedBy: 'client',
        resolvedAt: 1
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the retry path reads only these fields.
  const ctx = {
    sessionId: 's',
    fence: 1,
    resolvedBy: 'client',
    now: () => 2,
    logger: { warn: () => {}, error: () => {} },
    readWork: async () => ({ current: true }),
    journal: { reads: { item: async () => saved } }
  } as unknown as AgentSessionTurnContext
  const answers = [{ questionId: 'q1', optionIds: [], other: ' wider ' }]
  const retry = { itemId, expectedRevision: 1, kind: 'question' as const, answers }
  expect((await performPrompt(ctx, retry)).ok).toBe(true)
})

it('does not answer a retry that sends a saved pick and note as typed words, or the reverse', async () => {
  const split = { questionId: 'q1', optionIds: ['main'], other: 'wider' }
  const typed = { questionId: 'q1', optionIds: [], other: 'main, wider' }
  // The note typed alone reads as the same note as the one beside the pick; only the pick differs.
  const noteOnly = { questionId: 'q1', optionIds: [], other: 'wider' }
  const retry = (stored: typeof split | typeof typed, sent: typeof split | typeof typed) => {
    const saved: AgentJournalRenderItem = {
      ...card,
      body: {
        kind: 'question',
        question: 'Which branch?',
        options: [{ id: 'main', label: 'main' }],
        freeTextQuestionId: 'q1',
        resolution: {
          state: 'resolved',
          selectedOptionId: stored.optionIds[0] ?? `q1:${encodeURIComponent(stored.other)}`,
          answers: [stored],
          resolvedBy: 'client',
          resolvedAt: 1
        }
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the retry path reads only these fields.
    const ctx = {
      sessionId: 's',
      fence: 1,
      resolvedBy: 'client',
      now: () => 2,
      logger: { warn: () => {}, error: () => {} },
      readWork: async () => ({ current: true }),
      journal: { reads: { item: async () => saved } }
    } as unknown as AgentSessionTurnContext
    const input = { itemId, expectedRevision: 1, kind: 'question' as const, answers: [sent] }
    return performPrompt(ctx, input)
  }
  expect((await retry(split, split)).ok).toBe(true)
  expect((await retry(split, typed)).ok).toBe(false)
  expect((await retry(typed, split)).ok).toBe(false)
  expect((await retry(noteOnly, noteOnly)).ok).toBe(true)
  expect((await retry(split, noteOnly)).ok).toBe(false)
  expect((await retry(noteOnly, split)).ok).toBe(false)
})

it('does not answer a retry that changes the spaces of words an empty-taking input kept', async () => {
  const saved: AgentJournalRenderItem = {
    ...card,
    body: {
      kind: 'question',
      question: 'Commit message?',
      options: [],
      freeTextQuestionId: 'q1',
      freeTextInput: { allowEmpty: true },
      resolution: {
        state: 'resolved',
        selectedOptionId: `q1:${encodeURIComponent('  x')}`,
        answers: [{ questionId: 'q1', optionIds: [], other: '  x' }],
        resolvedBy: 'client',
        resolvedAt: 1
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the retry path reads only these fields.
  const ctx = {
    sessionId: 's',
    fence: 1,
    resolvedBy: 'client',
    now: () => 2,
    logger: { warn: () => {}, error: () => {} },
    readWork: async () => ({ current: true }),
    journal: { reads: { item: async () => saved } }
  } as unknown as AgentSessionTurnContext
  const retry = (other: string) =>
    performPrompt(ctx, {
      itemId,
      expectedRevision: 1,
      kind: 'question',
      answers: [{ questionId: 'q1', optionIds: [], other }]
    })
  expect((await retry('  x')).ok).toBe(true)
  expect((await retry('x')).ok).toBe(false)
})

it('does not answer a retry that picks another choice of the same name with the same note', async () => {
  const saved: AgentJournalRenderItem = {
    ...card,
    body: {
      kind: 'question',
      question: 'Which branch?',
      options: [
        { id: 'o1', label: 'main' },
        { id: 'o2', label: 'main' }
      ],
      freeTextQuestionId: 'q1',
      resolution: {
        state: 'resolved',
        selectedOptionId: 'o1',
        answers: [{ questionId: 'q1', optionIds: ['o1'], other: 'wider' }],
        resolvedBy: 'client',
        resolvedAt: 1
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the retry path reads only these fields.
  const ctx = {
    sessionId: 's',
    fence: 1,
    resolvedBy: 'client',
    now: () => 2,
    logger: { warn: () => {}, error: () => {} },
    readWork: async () => ({ current: true }),
    journal: { reads: { item: async () => saved } }
  } as unknown as AgentSessionTurnContext
  const retry = (optionId: string) =>
    performPrompt(ctx, {
      itemId,
      expectedRevision: 1,
      kind: 'question',
      answers: [{ questionId: 'q1', optionIds: [optionId], other: 'wider' }]
    })
  expect((await retry('o1')).ok).toBe(true)
  expect((await retry('o2')).ok).toBe(false)
})
