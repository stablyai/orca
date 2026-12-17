import { expect, it } from 'vitest'
import { structuredAgentSessionOwnsCloseWork } from './structured-agent-session-close-work'
import type { StructuredAgentSessionConversationLifetimeHost } from './structured-agent-session-conversation-lifetime-host'

function hostWith(accepted: boolean) {
  return {
    sessions: new Map(),
    childWorkOpen: () => false,
    context: () => ({
      runtimeState: {
        hasDeliveryWork: () => false,
        acquireAborts: { has: () => false },
        deliveryOrder: { hasAccepted: () => accepted }
      }
    })
  } as unknown as StructuredAgentSessionConversationLifetimeHost
}

it('counts an accepted send as work the host owns, for dry runs and real closes alike', () => {
  expect(structuredAgentSessionOwnsCloseWork(hostWith(true), 's1')).toBe(true)
  expect(structuredAgentSessionOwnsCloseWork(hostWith(false), 's1')).toBe(false)
})
