import { expect, it } from 'vitest'
import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  admitStructuredAgentSessionHostInput,
  type StructuredAgentSessionInputAdmission
} from './structured-agent-session-input-admission'

it.each([100, 1000])('keeps one ordered step for each of %i text-only sends', async (count) => {
  let orderedSteps = 0
  let fits = 0
  const received: AgentJournalMessageItem[] = []
  const text: AgentJournalMessageItem = {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: 'Read this' }]
  }
  const image: AgentJournalMessageItem = {
    ...text,
    blocks: [...text.blocks, { type: 'image-ref', path: '/original.png' }]
  }
  const fitted: AgentJournalMessageItem = {
    ...text,
    blocks: [...text.blocks, { type: 'image-ref', path: '/prepared.png' }]
  }
  const admit = (body: AgentJournalMessageItem) =>
    admitStructuredAgentSessionHostInput({
      serialize: async (run) => {
        orderedSteps++
        return run()
      },
      validate: async () => {},
      prepare: async () => body,
      prepareImages: async () => {
        fits++
        return fitted
      },
      enqueue: (_mode, _retained, prepared): StructuredAgentSessionInputAdmission => {
        if (prepared) {
          received.push(prepared)
        }
        return { kind: 'sent', response: Promise.resolve() }
      },
      attempt: async (enqueue, prepared) => enqueue('own', false, prepared)
    })
  for (let index = 0; index < count; index++) {
    await admit(text)
  }
  expect(orderedSteps).toBe(count)
  expect(fits).toBe(0)
  expect(received).toEqual(Array.from({ length: count }, () => text))

  await admit(image)
  expect(orderedSteps).toBe(count + 2)
  expect(fits).toBe(1)
  expect(received.at(-1)).toEqual(fitted)
})
