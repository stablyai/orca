import { expect, it, vi } from 'vitest'
import type { ActionPayload } from '@a2ui/web_core/v1_0'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { createA2uiActionSender, serializeA2uiActionPayload } from './native-chat-a2ui-action'

const TARGET: RuntimeClientTarget = { kind: 'local' }

// The shape web_core's own outbound-envelope tests emit: a basic-catalog Button action.
const payload: ActionPayload = {
  name: 'submitForm',
  surfaceId: 'surface-1',
  sourceComponentId: 'btn-submit',
  timestamp: '2026-11-07T01:00:00.000Z',
  context: { query: 'hello', count: 2 }
}

const ENVELOPE =
  '{"version":"1.0","action":{"name":"submitForm","surfaceId":"surface-1","sourceComponentId":"btn-submit","timestamp":"2026-11-07T01:00:00.000Z","context":{"query":"hello","count":2}}}'

it('serializes the action envelope', () => {
  expect(serializeA2uiActionPayload(payload)).toBe(ENVELOPE)
})

it('sends the action envelope through the composer send path', () => {
  const sender = vi.fn()
  const send = createA2uiActionSender({ sessionId: 'session-1', target: TARGET, sender })
  send(payload)
  expect(sender).toHaveBeenCalledExactlyOnceWith({
    sessionId: 'session-1',
    target: TARGET,
    text: ENVELOPE,
    delivery: 'queue-if-active'
  })
})
