import { expect, it } from 'vitest'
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

function start(reviewer: DshDeliveryReviewer) {
  const review = new AcpPermissionReview('chat', reviewer)
  review.observe('turn', write)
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
  review.observe('turn', { ...write, rawInput: { ...write.rawInput, content: 'changed' } })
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
