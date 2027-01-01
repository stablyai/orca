import { expect, it } from 'vitest'
import { agentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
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

it('appends bot mention context for the provider without storing it in the journal, and skips typed-value fields', async () => {
  const delivered: unknown[] = []
  const saved: unknown[] = []
  const resolvedMentions: string[] = []
  const promptCard: AgentJournalRenderItem = {
    ...card,
    body: {
      kind: 'question',
      question: 'Who should handle this?',
      options: [],
      questions: [
        {
          id: 'q1',
          question: 'Who should handle this?',
          options: [],
          multiSelect: false,
          freeTextQuestionId: 'q1'
        },
        {
          id: 'q2',
          question: 'Callback URL',
          options: [],
          multiSelect: false,
          freeTextQuestionId: 'q2',
          freeTextInput: { typedValue: true }
        }
      ],
      resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null }
    }
  }
  const live = { activeTurn: { turnId: 't', item: { itemId: 'turn-item' } }, working: true }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: answering reads only these fields; the rest of the context is never touched here.
  const ctx = {
    sessionId: 's',
    fence: 1,
    resolvedBy: 'client',
    now: () => 2,
    logger: { warn: () => {}, error: () => {} },
    readWork: async (read: { kind: string }) => (read.kind === 'item' ? { current: true } : live),
    turnContext: {
      mentions: async (
        _sessionId: string,
        message: { blocks: readonly { type: string; text?: string }[] }
      ) => {
        const text = message.blocks.map((block) => block.text ?? '').join('')
        resolvedMentions.push(text)
        return "<orca_context>Scout is the user's Orca bot.</orca_context>"
      }
    },
    adapter: {
      answerPrompt: async (input: { response: unknown; commit: () => Promise<void> }) => {
        delivered.push(input.response)
        await input.commit()
      }
    },
    journal: {
      reads: { item: async () => promptCard },
      mutatePrompt: async (mutation: { resolution: unknown }) => {
        saved.push(mutation.resolution)
        return { itemId, revision: 2, cursor: null }
      },
      appendItem: async () => {},
      markPromptsDelivered: async () => {}
    }
  } as unknown as AgentSessionTurnContext

  const outcome = await performPrompt(ctx, {
    itemId,
    expectedRevision: 1,
    kind: 'question',
    answers: [
      { questionId: 'q1', optionIds: [], other: 'Ask [Bot: Scout](bot:b1) to review' },
      { questionId: 'q2', optionIds: [], other: '[Bot: Scout](bot:b1)' }
    ]
  })

  expect(outcome.ok).toBe(true)
  expect(resolvedMentions).toEqual(['Ask [Bot: Scout](bot:b1) to review'])
  expect(delivered).toEqual([
    {
      kind: 'answers',
      answers: [
        {
          questionId: 'q1',
          optionIds: [],
          other:
            "Ask [Bot: Scout](bot:b1) to review\n\n<orca_context>Scout is the user's Orca bot.</orca_context>"
        },
        { questionId: 'q2', optionIds: [], other: '[Bot: Scout](bot:b1)' }
      ]
    }
  ])
  expect(saved).toEqual([
    expect.objectContaining({
      answers: [
        { questionId: 'q1', optionIds: [], other: 'Ask [Bot: Scout](bot:b1) to review' },
        { questionId: 'q2', optionIds: [], other: '[Bot: Scout](bot:b1)' }
      ]
    })
  ])
})
