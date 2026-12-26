import { expect, it } from 'vitest'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { RuntimeSubscriptionRegistry } from '../../../../client/runtime-subscription-registry'
import {
  call,
  clearStructuredHostStub,
  hostStub
} from '../protocol/structured-agent-session-rpc.test-fixture'
import {
  SESSION,
  STRUCTURED_CLIENT
} from '../protocol/structured-agent-session-rpc-client.test-fixture'

it('bulk unsubscribe ends the voice and transcript registrations only for the departing chat', async () => {
  const registry = new RuntimeSubscriptionRegistry()
  const open = new Set([
    'agentSession:connection-a:session-alpha',
    'agentSession:connection-a:session-alpha:transcript',
    'voice:agentSession:connection-a:session-alpha',
    'voice:agentSession:connection-a:session-alpha:voice-frame',
    'voice:agentSession:connection-a:session-beta:voice-frame',
    'voice:agentSession:connection-b:session-alpha:voice-frame'
  ])
  for (const id of open) {
    registry.register(id, () => {
      open.delete(id)
    })
  }
  setStructuredAgentSessionHost(hostStub())
  try {
    const reply = await call(
      'agentSession.unsubscribe',
      { sessionId: SESSION },
      {
        ...STRUCTURED_CLIENT,
        connectionId: 'connection-a'
      },
      {
        cleanupSubscription: registry.cleanup.bind(registry),
        cleanupSubscriptionsByPrefix: registry.cleanupByPrefix.bind(registry)
      }
    )
    expect(reply).toMatchObject({ ok: true, result: { unsubscribed: true } })
    expect([...open]).toEqual([
      'voice:agentSession:connection-a:session-beta:voice-frame',
      'voice:agentSession:connection-b:session-alpha:voice-frame'
    ])
  } finally {
    clearStructuredHostStub()
  }
})
