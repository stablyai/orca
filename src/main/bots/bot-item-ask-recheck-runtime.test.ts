// The production adapters the re-check scheduler is given: the hold read never starts a host, and
// a missing host or a failed read holds; a re-check id is admitted to a direct read only when live.
import { afterEach, expect, it } from 'vitest'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { chatHoldsMailPassively } from './bot-item-ask-recheck-runtime'

afterEach(() => setStructuredAgentSessionHost(null))

const runtime = {
  bots: { list: () => [] },
  getOrchestrationDb: () => new OrchestrationDb(':memory:')
}

function hostWith(conversation: () => Promise<unknown>): void {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hold read only opens a conversation.
  setStructuredAgentSessionHost({ conversation } as unknown as StructuredAgentSessionHost)
}

it('holds with no host running, without starting one', async () => {
  setStructuredAgentSessionHost(null)
  expect(await chatHoldsMailPassively(runtime, 'home')).toBe(true)
})

it('holds when the read fails, and follows the journal when it answers', async () => {
  hostWith(async () => {
    throw new Error('journal busy')
  })
  expect(await chatHoldsMailPassively(runtime, 'home')).toBe(true)
  const answering = (holds: boolean) =>
    hostWith(async () => ({ journal: { queuedMessages: { failureHolds: async () => holds } } }))
  answering(false)
  expect(await chatHoldsMailPassively(runtime, 'home')).toBe(false)
  answering(true)
  expect(await chatHoldsMailPassively(runtime, 'home')).toBe(true)
})
