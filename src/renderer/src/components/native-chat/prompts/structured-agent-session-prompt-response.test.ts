import { beforeEach, expect, it, vi } from 'vitest'
import type { StructuredPromptItem } from '../../../../../shared/agent-session/view/structured-agent-session-message-projection'
import type { StructuredAgentSessionAction } from '../session/structured/writes/use-structured-agent-session-mutate'
import { respondToStructuredAgentSessionPrompt } from './structured-agent-session-prompt-response'

const host = vi.hoisted(() => ({ answers: true, notes: true }))

vi.mock('@/runtime/native-chat/host-capabilities/structured-agent-session-host-support', () => ({
  supportsStructuredAgentSessionQuestionAnswers: async () => host.answers,
  supportsStructuredAgentSessionQuestionAnswerNotes: async () => host.notes,
  supportsStructuredAgentSessionPromptCancel: async () => true
}))

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: answering reads only these fields.
const item = {
  itemId: 'ask',
  revision: 1,
  body: {
    kind: 'question',
    question: 'Which branch?',
    options: [{ id: 'm', label: 'main' }],
    freeTextQuestionId: 'q1'
  }
} as unknown as StructuredPromptItem

const picked = { questionId: 'q1', optionIds: ['m'], other: 'but wait' }
const folded = { questionId: 'q1', optionIds: [], other: 'main, but wait' }

async function sentFields(answer = picked): Promise<unknown> {
  const mutate = vi.fn(async (..._args: unknown[]) => null)
  await respondToStructuredAgentSessionPrompt({
    item,
    response: { kind: 'answers', answers: [answer] },
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only mutate is called.
    action: { target: { kind: 'local' }, mutate } as unknown as StructuredAgentSessionAction
  })
  return mutate.mock.calls[0]?.[2]
}

beforeEach(() => {
  host.answers = true
  host.notes = true
})

it('sends a pick and its note apart to a host that takes both', async () => {
  expect(await sentFields()).toEqual({ itemId: 'ask', expectedRevision: 1, answers: [picked] })
})

it('sends them as one typed answer to a host that refuses the two together', async () => {
  host.notes = false
  expect(await sentFields()).toEqual({ itemId: 'ask', expectedRevision: 1, answers: [folded] })
})

it('keeps the note in the packed optionId of a lone question', async () => {
  host.answers = false
  expect(await sentFields()).toEqual({
    itemId: 'ask',
    expectedRevision: 1,
    optionId: `q1:${encodeURIComponent('main, but wait')}`
  })
})

it('leaves a pick beside a blank note as a pick', async () => {
  host.notes = false
  const blank = { ...picked, other: '  ' }
  expect(await sentFields(blank)).toEqual({ itemId: 'ask', expectedRevision: 1, answers: [blank] })
})
