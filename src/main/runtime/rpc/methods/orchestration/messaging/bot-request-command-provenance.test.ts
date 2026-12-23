import { afterEach, expect, it, vi } from 'vitest'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import { DOCS_CHAT, RANGER_THREAD, setupBotMail } from './bot-recipient.test-fixture'
import { botChat } from '../federation/sending-bot-turn.test-fixture'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'

vi.mock(
  '../../../../../bots/bot-session-tabs',
  async () => (await import('./bot-recipient.test-fixture')).botSessionTabsMock
)
vi.mock(
  '../../../../../bots/bot-chat-session',
  async () => (await import('./bot-recipient.test-fixture')).botChatSessionMock
)
vi.mock(
  '../../../../../bots/bot-chat-mail-hold',
  async () => (await import('./bot-recipient.test-fixture')).botChatMailHoldMock
)
vi.mock(
  '../../../../../bots/bot-chat-status-line',
  async () => (await import('./bot-recipient.test-fixture')).botChatStatusLineMock
)

const harness = createOrchestrationRpcHarness()

afterEach(() => {
  setStructuredAgentSessionHost(null)
  vi.restoreAllMocks()
  harness.cleanup()
})

it('records a local self-named command as unverified provenance in bot mail', async () => {
  const mail = setupBotMail(harness)
  const conversations = new Map(
    [RANGER_THREAD, DOCS_CHAT].map((id) => [id, botChat('Chat', id).record])
  )
  const host = {
    deps: {
      store: {
        getConversation: (id: string) => conversations.get(id) ?? null,
        listConversations: () => [...conversations.values()],
        getVisibleSessionTabIndex: () => ({ present: false, sessionIds: [] })
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: routing reads only the host's record store.
  setStructuredAgentSessionHost(host as unknown as StructuredAgentSessionHost)
  await harness.call(
    'orchestration.send',
    { from: 'qa-gate', to: 'bot:Docs', type: 'handoff', subject: 'Check', body: 'Review' },
    { runtime: mail.runtime }
  )
  const rows = () => mail.db.getAllMessagesForHandle(`orca_session_id:${DOCS_CHAT}`)
  const row = rows().find((message) => message.from_handle === 'qa-gate')!
  const request = mail.db.getBotRequest(row.id)!
  expect(JSON.parse(request.record).fromLocalCommand).toBe(true)
  expect(JSON.parse(row.payload ?? 'null').botRequest).toMatchObject({
    from: 'qa-gate',
    for: 'your owner',
    sentBy:
      'A local command or process without an identified Orca session supplied its own sender name. Orca cannot verify who typed it; it may be automated.'
  })

  await mail.send(RANGER_THREAD, { to: 'bot:Docs', type: 'handoff', body: 'Review' })
  await harness.call(
    'orchestration.send',
    { from: 'remote-user', to: 'bot:Docs', type: 'handoff', subject: 'Check', body: 'Review' },
    { runtime: mail.runtime, pairedDeviceId: 'paired-device' }
  )
  for (const from of [`orca_session_id:${RANGER_THREAD}`, 'remote-user']) {
    const id = rows().find((message) => message.from_handle === from)!.id
    expect(JSON.parse(mail.db.getBotRequest(id)!.record).fromLocalCommand).toBeUndefined()
  }
})
