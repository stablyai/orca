import { afterEach, expect, it } from 'vitest'
import { agentSessionConversationView } from '../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { agentSessionRecordFixture } from '../native-chat/testing/agent-session-record-test-fixture'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { botItemChatOpenTarget } from './bot-mail-chat'
import { makeTestBot } from './bot.test-fixture'

const HOME = '11111111-1111-4111-8111-111111111111'
const OPEN = '22222222-2222-4222-8222-222222222222'
const CLOSED = '33333333-3333-4333-8333-333333333333'
const UNREADABLE = '44444444-4444-4444-8444-444444444444'

const db = new OrchestrationDb(':memory:')
afterEach(() => {
  setStructuredAgentSessionHost(null)
  db.close()
})

it('leaves an item’s own chat only for a Home Chat confirmed closed', async () => {
  const bot = makeTestBot({ chatSessionId: HOME, shares: [] })
  const records = new Map(
    [HOME, OPEN, CLOSED].map((sessionId) => [
      sessionId,
      agentSessionRecordFixture({
        sessionId,
        provider: 'codex',
        location: { workspaceId: folderWorkspaceKey(bot.folderWorkspaceId) }
      })
    ])
  )
  const views = [...records.values()].map((record) => agentSessionConversationView(record))
  const store = {
    getRecord: (id: string) => records.get(id) ?? null,
    getConversation: (id: string) => views.find((view) => view.sessionId === id) ?? null,
    listConversations: () => views,
    isSessionTabVisible: (id: string) => id !== CLOSED,
    getVisibleSessionTabIndex: () => ({ present: true, sessionIds: [HOME, OPEN] })
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a reach check reads only these store members.
  setStructuredAgentSessionHost({ deps: { store } } as unknown as StructuredAgentSessionHost)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a reach check reads only these runtime members.
  const runtime = {
    ensureStructuredAgentSessionHost: async () => {},
    getOrchestrationDb: () => db,
    lookAround: { botOfLook: () => null, botOfTidyUp: () => null }
  } as unknown as Parameters<typeof botItemChatOpenTarget>[0]
  const opens = (kind: 'home' | 'chat', chatId: string) =>
    botItemChatOpenTarget(runtime, bot, { chatId, source: { kind, title: null } })

  expect(await opens('home', CLOSED)).toBe(HOME)
  expect(await opens('home', OPEN)).toBe(OPEN)
  expect(await opens('home', UNREADABLE)).toBe(UNREADABLE)
  expect(await opens('chat', CLOSED)).toBe(CLOSED)
})
