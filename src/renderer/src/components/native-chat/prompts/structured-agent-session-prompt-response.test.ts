import { beforeEach, expect, it, vi } from 'vitest'
import type { StructuredPromptItem } from '../../../../../shared/agent-session/view/structured-agent-session-message-projection'
import type { StructuredAgentSessionAction } from '../session/structured/writes/use-structured-agent-session-mutate'
import { respondToStructuredAgentSessionPrompt } from './structured-agent-session-prompt-response'

const host = vi.hoisted(() => ({ answers: true }))

vi.mock('@/runtime/native-chat/host-capabilities/structured-agent-session-host-support', () => ({
  supportsStructuredAgentSessionQuestionAnswers: async () => host.answers,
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
})

it('sends a pick and its note apart to a host that takes both', async () => {
  expect(await sentFields()).toEqual({ itemId: 'ask', expectedRevision: 1, answers: [picked] })
})

it('sends a pick and its note as answers even when the answers probe fails', async () => {
  host.answers = false
  expect(await sentFields()).toEqual({ itemId: 'ask', expectedRevision: 1, answers: [picked] })
})

it('leaves a pick beside a blank note as a pick', async () => {
  const blank = { ...picked, other: '  ' }
  expect(await sentFields(blank)).toEqual({ itemId: 'ask', expectedRevision: 1, answers: [blank] })
  // A host without answers takes it as the lone pick, which a blank note does not hold back.
  host.answers = false
  expect(await sentFields(blank)).toEqual({ itemId: 'ask', expectedRevision: 1, optionId: 'm' })
})
