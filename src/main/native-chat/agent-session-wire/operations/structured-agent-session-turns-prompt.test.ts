import { expect, it } from 'vitest'
import { agentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { answerClaudeStructuredPrompt } from '../../../claude/structured/journal/claude-structured-prompt-ownership'
import type { ClaudeSession } from '../../../claude/structured/claude-structured-session-state'
import { claudeElicitationForm } from '../../../claude/structured/permissions/claude-mcp-elicitation'
import { ClaudePromptRegistry } from '../../../claude/structured/permissions/claude-prompt-registry'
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

it('refuses invalid form dates with promptAnswerInvalid and the failing field instead of optionRejected', async () => {
  const elicitation = claudeElicitationForm({
    serverName: 'calendar',
    message: 'Schedule an event',
    requestedSchema: {
      type: 'object',
      properties: {
        start_date: { type: 'string', format: 'date', title: 'Start date' },
        reminder: { type: 'string', format: 'date-time' }
      }
    }
  })!
  const prompts = new ClaudePromptRegistry()
  const registered = prompts.registerElicitation({
    requestId: 'r1',
    serverName: 'calendar',
    form: elicitation,
    settle: () => {}
  })!
  prompts.bindJournalItemId(itemId, registered.promptKey)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: answerClaudeStructuredPrompt reads only fence, acquisitionGeneration, and prompts before commit.
  const session = { fence: 1, acquisitionGeneration: 1, prompts } as unknown as ClaudeSession
  const sessions = new Map<string, ClaudeSession>([['s', session]])
  const formCard: AgentJournalRenderItem = {
    ...card,
    body: elicitation.body
  }
  const live = { activeTurn: { turnId: 't', item: { itemId: 'turn-item' } }, working: true }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: performPrompt reads only these fields on the turn context.
  const ctx = {
    sessionId: 's',
    fence: 1,
    resolvedBy: 'client',
    now: () => 2,
    logger: { warn: () => {}, error: () => {} },
    readWork: async (read: { kind: string }) => (read.kind === 'item' ? { current: true } : live),
    adapter: {
      answerPrompt: (request: Parameters<StructuredAgentSessionAdapter['answerPrompt']>[0]) =>
        answerClaudeStructuredPrompt({ request, sessions })
    },
    journal: {
      reads: { item: async () => formCard },
      mutatePrompt: async () => ({ itemId, revision: 2, cursor: null })
    }
  } as unknown as AgentSessionTurnContext

  const badDate = await performPrompt(ctx, {
    itemId,
    expectedRevision: 1,
    kind: 'question',
    answers: [
      { questionId: 'q1', optionIds: [], other: '2027-02-29' },
      { questionId: 'q2', optionIds: [], other: '' }
    ]
  })
  expect(badDate).toEqual({
    ok: false,
    refusal: expect.objectContaining({
      code: 'agent_session_operation_invalid',
      details: {
        reason: 'promptAnswerInvalid',
        answerProblem: { kind: 'invalidDate', field: 'Start date' }
      }
    })
  })

  const badDateTime = await performPrompt(ctx, {
    itemId,
    expectedRevision: 1,
    kind: 'question',
    answers: [
      { questionId: 'q1', optionIds: [], other: '2028-02-29' },
      { questionId: 'q2', optionIds: [], other: '2028-02-29T09:30:00' }
    ]
  })
  expect(badDateTime).toEqual({
    ok: false,
    refusal: expect.objectContaining({
      code: 'agent_session_operation_invalid',
      details: {
        reason: 'promptAnswerInvalid',
        answerProblem: { kind: 'invalidDateTime', field: 'reminder' }
      }
    })
  })
})
