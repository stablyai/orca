import { OpaqueIdSchema } from '@orca-cloud/push-contract'
import { expect, it } from 'vitest'
import { z } from 'zod'
import { CONNECTOR_LIMITS } from './connector-limits.js'
import { ConnectorConversationSchema } from './connector-wire-scalars.js'
import { ConnectorEventsRequestSchema, ConnectorPendingPromptSchema } from './event-messages.js'

// The prompt event as v1.4.324 and the connector released with it read it. Frozen: never update it.
const ReleasedPromptEventSchema = z.object({
  conversation: ConnectorConversationSchema,
  paneKey: OpaqueIdSchema,
  kind: z.literal('prompt'),
  prompt: ConnectorPendingPromptSchema,
  answered: z.literal(true).optional(),
  answeredWith: z
    .string()
    .min(1)
    .max(CONNECTOR_LIMITS.maxPromptAnsweredWithChars)
    .optional()
    .catch(undefined)
})

const asked = {
  kind: 'prompt',
  conversation: { source: 'slack', externalId: 'T0DEMO:C0DEMO:1700000001.000100' },
  paneKey: 'pane-1',
  prompt: {
    kind: 'question',
    promptId: 'q-1',
    question: 'Which color?',
    options: [{ id: '1', label: 'Red' }],
    raisedBy: 'conversation',
    byReply: true,
    outlivesTurn: true
  }
}
const answered = { ...asked, answered: true }
const now = (event: unknown) =>
  ConnectorEventsRequestSchema.parse({ v: 2, helloRev: 1, seq: 0, events: [event] }).events[0]

it('has a released cloud take a question that only closed as it takes one answered in Orca', () => {
  expect(ReleasedPromptEventSchema.parse({ ...answered, closed: true })).toEqual(answered)
})

it('reads a released app’s prompts as before, and never refuses one over closed', () => {
  for (const event of [asked, answered, { ...answered, answeredWith: 'Red' }]) {
    expect(now(event)).toStrictEqual(ReleasedPromptEventSchema.parse(event))
  }
  expect(now({ ...answered, closed: true })).toEqual({ ...answered, closed: true })
  expect(now({ ...answered, closed: 'later' })).toEqual(answered)
})
