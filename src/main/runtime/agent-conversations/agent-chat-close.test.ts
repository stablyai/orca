import { beforeEach, expect, it, vi } from 'vitest'
import type { RpcContext } from '../rpc/core'
import type { ResolvedAgentConversation } from './agent-conversation-address'

const state = vi.hoisted(() => ({ clearCommitted: false }))
const closeForUser = vi.hoisted(() => vi.fn(async () => {}))

vi.mock('./agent-conversation-list', () => ({
  // A /clear commits while chat close awaits the placement lookup.
  agentConversationPlaces: vi.fn(async () => {
    state.clearCommitted = true
    return [{ kind: 'chat' }]
  })
}))
vi.mock('../orchestration/addressing/session-lineage/structured-session-lineage', () => ({
  resolveLineageRunningSession: vi.fn(() => {
    const sessionId = state.clearCommitted ? 'replacement-session' : 'root-session'
    return { kind: 'here', sessionId, record: {}, lineage: ['root-session'] }
  })
}))
vi.mock(
  '../rpc/methods/structured-sessions/conversation/structured-agent-session-close-method',
  () => ({ closeStructuredAgentSessionForUser: closeForUser })
)
vi.mock('../rpc/methods/structured-sessions/creation/structured-agent-session-gate', () => ({
  requireCloseStructuredHost: vi.fn()
}))
vi.mock('../../native-chat/agent-session-wire/host/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: () => ({ tabs: { getSessionTabId: () => 'tab-1' } })
}))
vi.mock('../../bots/chats/bot-session-tabs', () => ({ runsForBot: () => false }))

const { closeAgentChat } = await import('./agent-chat-close')

beforeEach(() => {
  state.clearCommitted = false
  closeForUser.mockClear()
})

it('closes the session a /clear committed during the placement lookup', async () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: closeAgentChat reads only runtime.bots and parts.sessions here; the close helper is mocked.
  const ctx = { runtime: { bots: {}, parts: { sessions: {} } } } as unknown as RpcContext
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the lineage walk and placement lookup that read record and store are mocked.
  const resolved = {
    kind: 'chat',
    orcaSessionId: 'root-session',
    record: { sessionId: 'root-session' },
    store: {}
  } as unknown as ResolvedAgentConversation

  const result = await closeAgentChat(ctx, resolved)

  expect(closeForUser).toHaveBeenCalledTimes(1)
  expect(closeForUser).toHaveBeenCalledWith(ctx, 'replacement-session', expect.any(Function))
  expect(result).toEqual({ orcaSessionId: 'root-session', sessionId: 'replacement-session' })
})
