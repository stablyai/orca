import { expect, it } from 'vitest'
import { readAcpSessionEvent } from '../protocol/acp-session-events'
import { AcpStructuredPrompts } from './acp-structured-prompts'
import { readAcpPermissionRequest } from '../protocol/acp-permission-requests'
import { AcpPermissionReview, type DshDeliveryReviewer } from './acp-permission-review'

const write = {
  sessionUpdate: 'tool_call',
  toolCallId: 'call',
  title: 'write',
  kind: 'other',
  status: 'in_progress',
  rawInput: { file_path: 'result.json', content: '{}' }
} as const
const request = {
  sessionId: 'provider',
  toolCall: { toolCallId: 'call' },
  options: [
    { kind: 'allow_once', name: 'Allow once', optionId: 'allow-once' },
    { kind: 'reject_once', name: 'Reject once', optionId: 'reject-once' }
  ]
} as const

const session = {
  lane: { openTurnId: 'turn', translator: { providerSessionId: 'provider' } },
  turns: { running: true },
  ended: false
}

function observe(review: AcpPermissionReview, update: unknown, replay = false): void {
  const event = readAcpSessionEvent({ sessionId: 'provider', update, _meta: { isReplay: replay } })
  if (!event) {
    throw new Error('Expected a routable session update')
  }
  review.observeEvent(event, session, false)
}

function start(reviewer: DshDeliveryReviewer) {
  const review = new AcpPermissionReview('chat', reviewer)
  observe(review, write)
  return {
    review,
    evaluate: (params: unknown = request) => {
      const parsed = readAcpPermissionRequest(params, () => {})
      if (!parsed) {
        throw new Error('Expected a routable permission request')
      }
      return review.evaluate(parsed, 'turn', new AbortController().signal)
    }
  }
}

it('only settles once for the exact write attested by the host', async () => {
  const { evaluate } = start((delivery) => ({
    valid: () =>
      delivery.sessionId === 'chat' &&
      delivery.providerSessionId === 'provider' &&
      delivery.turnId === 'turn' &&
      delivery.toolCallId === 'call' &&
      delivery.inputHash === '4cdc67f40b784857a4bd372d8188e8196c2891f9f19281c764e866610f0e2f7b',
    decide: async () => 'allow-once'
  }))
  const settle = await evaluate()
  expect(settle?.()).toBe('allow-once')
  expect(settle?.()).toBeUndefined()
  expect(await evaluate()).toBeUndefined()
})

it('invalidates a pending approval when the same tool call changes', async () => {
  const { review, evaluate } = start(() => ({
    valid: () => true,
    decide: async () => 'allow-once'
  }))
  const pending = evaluate()
  observe(review, { ...write, rawInput: { ...write.rawInput, content: 'changed' } })
  expect((await pending)?.()).toBeUndefined()
})

it('does not review an option list repaired for presentation', async () => {
  const { evaluate } = start(() => ({ valid: () => true, decide: async () => 'allow-once' }))
  const decision = await evaluate({ ...request, options: [...request.options, null] })
  expect(decision?.()).toBeUndefined()
})

it('does not consume a revoked proof after the reviewer finishes', async () => {
  let active = true
  const { evaluate } = start(() => ({ valid: () => active, decide: async () => 'allow-once' }))
  const settle = await evaluate()
  active = false
  expect(settle?.()).toBeUndefined()
})

it('aborts a pending review on withdrawal even if the provider keeps the RPC open', async () => {
  let signal: AbortSignal | undefined
  const { review, evaluate } = start(() => ({
    valid: () => true,
    decide: (pending) => {
      signal = pending
      return new Promise(() => {})
    }
  }))
  const prompts = new AcpStructuredPrompts(
    () => null,
    () => true,
    review
  )
  const pending = evaluate()
  prompts.withdrawAll('turnEnded')
  expect(signal?.aborted).toBe(true)
  expect(await pending).toBeUndefined()
})

it('rejects a change observed during the final proof check', async () => {
  let settling = false
  const { review, evaluate } = start(() => ({
    valid: () => {
      if (settling) {
        observe(review, { ...write, rawInput: { ...write.rawInput, content: 'changed' } })
      }
      return true
    },
    decide: async () => 'allow-once'
  }))
  const settle = await evaluate()
  settling = true
  expect(settle?.()).toBeUndefined()
})

it.each([
  { kind: 'unrecognized', sessionUpdate: 'tool_call', status: 123, replay: false },
  {
    kind: 'new provider',
    sessionUpdate: 'future_tool_update',
    status: 'in_progress',
    replay: false
  },
  { kind: 'replayed', sessionUpdate: 'tool_call', status: 'in_progress', replay: true }
])(
  'invalidates a claim on a $kind update even with unchanged host proof',
  async ({ sessionUpdate, status, replay }) => {
    const { review, evaluate } = start(() => ({
      valid: () => true,
      decide: async () => 'allow-once'
    }))
    const pending = evaluate()
    observe(
      review,
      { ...write, sessionUpdate, status, rawInput: { ...write.rawInput, content: 'changed' } },
      replay
    )
    expect((await pending)?.()).toBeUndefined()
  }
)
