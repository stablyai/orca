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

function answering(answerPrompt: StructuredAgentSessionAdapter['answerPrompt']) {
  const marks: JournalPromptDeliveredInput[] = []
  const statuses: string[] = []
  const live = { activeTurn: { turnId: 't', item: { itemId: 'turn-item' } }, working: true }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: answering reads only these fields; the rest of the context is never touched here.
  const ctx = {
    sessionId: 's',
    fence: 1,
    resolvedBy: 'client',
    now: () => 2,
    readWork: async (read: { kind: string }) => (read.kind === 'item' ? { current: true } : live),
    adapter: { answerPrompt },
    journal: {
      reads: { item: async () => card },
      mutatePrompt: async () => ({ itemId, revision: 2, cursor: null }),
      appendItem: async (identity: { clientMessageId: string }) => {
        statuses.push(identity.clientMessageId)
      },
      markPromptsDelivered: async (input: JournalPromptDeliveredInput) => {
        marks.push(input)
      }
    }
  } as unknown as AgentSessionTurnContext
  return {
    marks,
    statuses,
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
