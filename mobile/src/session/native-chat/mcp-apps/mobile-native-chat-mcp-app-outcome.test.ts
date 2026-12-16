import { expect, it } from 'vitest'
import { createFakeRpcClient } from '../../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { mobileMcpAppOutcome } from './mobile-native-chat-mcp-app-outcome'

it('keeps a newer lost result blocked when another reader acknowledges an earlier one', () => {
  const source = { client: createFakeRpcClient(), clientKey: 1, sessionId: 'chat', draftKey: null }
  const first = mobileMcpAppOutcome(source, 'item', 'view')
  first.markUnknown()
  const earlier = first.snapshot()
  if (!earlier) {
    throw new Error('Missing initial warning')
  }

  const reopened = mobileMcpAppOutcome({ ...source }, 'item', 'view')
  expect(reopened.snapshot()).toBe(earlier)
  first.markUnknown()
  reopened.acknowledge(earlier)
  const current = reopened.snapshot()
  if (!current) {
    throw new Error('A stale acknowledgement allowed a duplicate call')
  }
  expect(mobileMcpAppOutcome(source, 'item', 'other').snapshot()).toBeUndefined()
  reopened.acknowledge(current)
  expect(first.snapshot()).toBeUndefined()
})
