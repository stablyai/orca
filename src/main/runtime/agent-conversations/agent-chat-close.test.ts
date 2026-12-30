import { beforeEach, expect, it, vi } from 'vitest'
import { AGENT_CONVERSATION_REFUSAL_CODES } from '#shared/agent-conversations/agent-conversation-contracts'
import type { RpcContext } from '../rpc/core'
import type { ResolvedAgentConversation } from './agent-conversation-address'

const state = vi.hoisted(() => ({
  clearCommitted: false,
  hasStatusRow: true,
  visibleTabs: new Set<string>(),
  botRun: false
}))
const closeForUser = vi.hoisted(() => vi.fn(async () => {}))

vi.mock('./agent-conversation-list', () => ({
  // A /clear commits while chat close awaits the placement lookup.
  agentConversationPlaces: vi.fn(async () => {
    state.clearCommitted = true
    return state.hasStatusRow ? [{ kind: 'chat' }] : []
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
  getStructuredAgentSessionHost: () => ({
    tabs: { isSessionTabVisible: (id: string) => state.visibleTabs.has(id) }
  })
}))
vi.mock('../../bots/chats/bot-session-tabs', () => ({ runsForBot: () => state.botRun }))

const { closeAgentChat } = await import('./agent-chat-close')

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: closeAgentChat reads only these runtime parts here; the close helper is mocked.
const ctx = {
  runtime: { parts: { bots: { records: {} }, sessions: {} } }
} as unknown as RpcContext
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the lineage walk and placement lookup that read record and store are mocked.
const resolved = {
  kind: 'chat',
  orcaSessionId: 'root-session',
  record: { sessionId: 'root-session' },
  store: {}
} as unknown as ResolvedAgentConversation

beforeEach(() => {
  state.clearCommitted = false
  state.hasStatusRow = true
  state.visibleTabs = new Set(['replacement-session'])
  state.botRun = false
  closeForUser.mockClear()
})

it('closes the session a /clear committed during the placement lookup', async () => {
  const result = await closeAgentChat(ctx, resolved)

  expect(closeForUser).toHaveBeenCalledTimes(1)
  expect(closeForUser).toHaveBeenCalledWith(ctx, 'replacement-session', expect.any(Function))
  expect(result).toEqual({ orcaSessionId: 'root-session', sessionId: 'replacement-session' })
})

it.each([false, true])(
  'closes an open chat with no messages, which has no status row (bot chat: %s)',
  async (botRun) => {
    state.hasStatusRow = false
    state.botRun = botRun

    await closeAgentChat(ctx, resolved)

    expect(closeForUser).toHaveBeenCalledTimes(1)
  }
)

it('closes a running chat that has a status row but no tab', async () => {
  state.visibleTabs.clear()

  await closeAgentChat(ctx, resolved)

  expect(closeForUser).toHaveBeenCalledTimes(1)
})

it.each([
  { name: 'a chat with no tab and no status row', hasStatusRow: false, botRun: false },
  { name: 'a bot chat whose tab is closed', hasStatusRow: true, botRun: true }
])('refuses $name as not open', async ({ hasStatusRow, botRun }) => {
  state.visibleTabs.clear()
  state.hasStatusRow = hasStatusRow
  state.botRun = botRun

  await expect(closeAgentChat(ctx, resolved)).rejects.toMatchObject({
    code: AGENT_CONVERSATION_REFUSAL_CODES.notOpen
  })
  expect(closeForUser).not.toHaveBeenCalled()
})
