import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentSessionConversationView } from '../../../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { applyBotUpdates } from '../../../../../../shared/rpc-contract/bots-params'
import { BotItemsStore } from '../../../../../bots/bot-items-store'
import type * as BotGroupRuntime from '../../../../../bots/bot-group-runtime'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import type { RpcContext } from '../../../core'
import type * as BotsChats from '../../bots-chats'
import { addItem } from '../../bots-items-add'
import { updateBot } from '../../bots-update'
import { deliverPeerMailToBot } from '../federation/peer-mail-bot-delivery'
import { botChat, runningTurnItems } from '../federation/sending-bot-turn.test-fixture'
import { COORDINATOR_PANE_KEY, createOrchestrationRpcHarness } from '../rpc-test-harness'
import {
  caller,
  closeBotSession,
  DOCS_CHAT,
  DOCS_THREAD,
  journals,
  memoryBotItemsRemote,
  RANGER_THREAD,
  sessionsOf,
  setupBotMail,
  startBotSession
} from './bot-recipient.test-fixture'
import type * as RecipientRouting from './recipient-routing'

const WORKSPACE_A = 'aaaa1111-1111-4111-8111-111111111111'
const WORKSPACE_A_CLEARED = 'aaaa2222-2222-4222-8222-222222222222'
const WORKSPACE_B = 'bbbb1111-1111-4111-8111-111111111111'
const SIDE_CHAT_1 = 'cccc1111-1111-4111-8111-111111111111'
const SIDE_CHAT_2 = 'cccc2222-2222-4222-8222-222222222222'
const SIDE_CHAT_3 = 'cccc3333-3333-4333-8333-333333333333'
const SIDE_CHAT_UNBOUND = 'cccc4444-4444-4444-8444-444444444444'
const RANGER_GROUP = 'bot-group-member-ranger-g1'
const DOCS_GROUP = 'bot-group-member-docs-g1'

const peerScope = vi.hoisted(() => vi.fn())
const reachByChat = vi.hoisted(() => new Map<string, BotsChats.BotChatMailReach>())

vi.mock('../../../../../bots/bot-group-runtime', async (original) => ({
  ...(await original<typeof BotGroupRuntime>()),
  runtimeBotGroups: () => ({ peerScope, assertPeerScope: () => {}, noteMailed: () => {} })
}))
vi.mock('../../bots-chats', async (original) => {
  const actual = await original<typeof BotsChats>()
  const reachOf = (id: string): BotsChats.BotChatMailReach =>
    reachByChat.get(id) ?? { kind: 'reachable', title: null, sessionId: id }
  return {
    ...actual,
    botChatMailReach: async (_runtime: unknown, _bot: unknown, id: string) => reachOf(id),
    botChatMailReachNow: (_runtime: unknown, _bot: unknown, id: string) => reachOf(id),
    botChatTakingMail: async (_runtime: unknown, _bot: unknown, id: string) => {
      const reach = reachOf(id)
      return reach.kind === 'reachable' ? { title: reach.title, sessionId: reach.sessionId } : null
    }
  }
})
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
vi.mock('./recipient-routing', async (original) =>
  (await import('./bot-recipient.test-fixture')).recipientRoutingMock(
    await original<typeof RecipientRouting>()
  )
)

function installSessionStore(
  records: Map<string, AgentSessionConversationView>,
  unreadable: ReadonlySet<string> = new Set()
): void {
  const host = {
    publishBackgroundTasks: () => {},
    deps: {
      store: {
        getConversation: (id: string) => records.get(id) ?? null,
        listConversations: () => [...records.values()],
        isSessionUnreadable: (id: string) => unreadable.has(id)
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests stub only the session store reader.
  setStructuredAgentSessionHost(host as unknown as StructuredAgentSessionHost)
}

describe('per-bot default chat routing', () => {
  const harness = createOrchestrationRpcHarness()
  const fixtureSessions = { ranger: [...sessionsOf.ranger!], docs: [...sessionsOf.docs!] }
  let mail: ReturnType<typeof setupBotMail>
  let items: BotItemsStore
  let records: Map<string, AgentSessionConversationView>
  let unreadable: Set<string>

  beforeEach(() => {
    mail = setupBotMail(harness)
    mail.bots.find((entry) => entry.id === 'docs')!.chatSessionId = DOCS_CHAT
    sessionsOf.ranger = [...fixtureSessions.ranger, RANGER_GROUP]
    sessionsOf.docs = [
      ...fixtureSessions.docs,
      SIDE_CHAT_1,
      SIDE_CHAT_2,
      SIDE_CHAT_3,
      SIDE_CHAT_UNBOUND,
      DOCS_GROUP
    ]
    reachByChat.clear()
    peerScope.mockReset()
    peerScope.mockResolvedValue(null)
    records = new Map([
      [WORKSPACE_A, botChat('Workspace A', WORKSPACE_A).record],
      [WORKSPACE_B, botChat('Workspace B', WORKSPACE_B).record],
      [RANGER_THREAD, botChat('Ranger Thread', RANGER_THREAD).record],
      [DOCS_CHAT, botChat('Docs Home', DOCS_CHAT).record],
      [DOCS_THREAD, botChat('Docs Thread', DOCS_THREAD).record]
    ])
    unreadable = new Set()
    installSessionStore(records, unreadable)
    items = BotItemsStore.open(':memory:')
    vi.spyOn(mail.runtime.botItems, 'store').mockReturnValue(memoryBotItemsRemote(items))
    let created = 0
    const ids = [SIDE_CHAT_1, SIDE_CHAT_2, SIDE_CHAT_3, SIDE_CHAT_UNBOUND]
    startBotSession.mockImplementation(async () => {
      const next = ids[created] ?? SIDE_CHAT_UNBOUND
      created += 1
      records.set(next, botChat(`Side ${created}`, next).record)
      return next
    })
  })

  afterEach(() => {
    Object.assign(sessionsOf, {
      ranger: [...fixtureSessions.ranger],
      docs: [...fixtureSessions.docs]
    })
    setStructuredAgentSessionHost(null)
    items.dispose()
    vi.restoreAllMocks()
    harness.cleanup()
  })

  const docs = () => mail.bots.find((entry) => entry.id === 'docs')!
  const delivered = () =>
    mail.db.db
      .prepare('SELECT to_handle FROM messages ORDER BY rowid')
      .all()
      .map((row) => row.to_handle)
  const binding = (sourceKey: string) =>
    mail.db.getBotSourceChatBinding({ botId: 'docs', scopeKey: 'owner', sourceKey })

  it('reuses one bound side chat per source session, follows /clear lineage, and isolates sources', async () => {
    await mail.send(WORKSPACE_A, { to: 'bot:Docs', type: 'question', subject: 'Legacy home' })
    docs().defaultChatRouting = 'per_source_session'

    await mail.send(WORKSPACE_A, { to: 'bot:Docs', type: 'question', subject: 'Q1 from A' })
    await mail.send(WORKSPACE_A, { to: 'bot:Docs', type: 'handoff', subject: 'H2 from A' })
    await mail.send(WORKSPACE_B, { to: 'bot:Docs', type: 'question', subject: 'Q1 from B' })
    records.set(WORKSPACE_A, {
      ...botChat('Workspace A', WORKSPACE_A).record,
      conversationCommand: {
        command: 'clear',
        state: 'completed',
        phase: 'committed',
        operationId: 'op-clear-1',
        callerKey: 'test',
        replacementSessionId: WORKSPACE_A_CLEARED
      }
    })
    records.set(WORKSPACE_A_CLEARED, botChat('Workspace A (cleared)', WORKSPACE_A_CLEARED).record)
    await mail.send(WORKSPACE_A_CLEARED, { to: 'bot:Docs', type: 'question', subject: 'Cleared' })

    expect(startBotSession).toHaveBeenCalledTimes(2)
    expect(delivered()).toEqual([
      `orca_session_id:${DOCS_CHAT}`,
      `orca_session_id:${SIDE_CHAT_1}`,
      `orca_session_id:${SIDE_CHAT_1}`,
      `orca_session_id:${SIDE_CHAT_2}`,
      `orca_session_id:${SIDE_CHAT_1}`
    ])
    expect(binding(`session:${WORKSPACE_A}`)).toBe(SIDE_CHAT_1)
    expect(binding(`session:${WORKSPACE_B}`)).toBe(SIDE_CHAT_2)
  })

  it('serializes concurrent first sends from one source session into a single side chat', async () => {
    docs().defaultChatRouting = 'per_source_session'
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let calls = 0
    startBotSession.mockImplementation(async () => {
      calls += 1
      if (calls === 1) {
        await gate
      }
      const id = calls === 1 ? SIDE_CHAT_1 : SIDE_CHAT_2
      records.set(id, botChat(`Side ${calls}`, id).record)
      return id
    })

    const first = mail.send(WORKSPACE_A, { to: 'bot:Docs', type: 'question', subject: 'P1' })
    const second = mail.send(WORKSPACE_A, { to: 'bot:Docs', type: 'question', subject: 'P2' })
    release()
    await Promise.all([first, second])

    expect(startBotSession).toHaveBeenCalledTimes(1)
    expect(delivered()).toEqual([
      `orca_session_id:${SIDE_CHAT_1}`,
      `orca_session_id:${SIDE_CHAT_1}`
    ])
  })

  it('honors explicit --chat home, --chat <id>, and --chat new without clobbering bindings or dedupe', async () => {
    docs().defaultChatRouting = 'per_source_session'
    journals[WORKSPACE_A] = runningTurnItems({
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: 'turn 1' }]
    })
    const same = { to: 'bot:Docs', type: 'question', subject: 'Same', body: 'Body' }

    await mail.send(WORKSPACE_A, same)
    const dup = await mail.sent(WORKSPACE_A, same)
    await mail.send(WORKSPACE_A, { ...same, chat: 'home' })
    await mail.send(WORKSPACE_A, { ...same, chat: 'new' })
    await mail.send(WORKSPACE_A, {
      to: 'bot:Docs',
      type: 'question',
      subject: 'Named',
      chat: DOCS_THREAD
    })

    expect(dup.duplicate).toBe(true)
    expect(delivered()).toEqual([
      `orca_session_id:${SIDE_CHAT_1}`,
      `orca_session_id:${DOCS_CHAT}`,
      `orca_session_id:${SIDE_CHAT_2}`,
      `orca_session_id:${DOCS_THREAD}`
    ])
    expect(binding(`session:${WORKSPACE_A}`)).toBe(SIDE_CHAT_1)
    await expect(
      mail.send(WORKSPACE_A, { to: 'term_1234', type: 'question', subject: 'Bad', chat: 'home' })
    ).rejects.toThrow(/--chat names one of a bot's chats/)
  })

  it('enforces exemptions for --item, Bot Groups, --type status, bot_self, identity-less, and peer mail', async () => {
    docs().defaultChatRouting = 'per_source_session'
    const item = items.add(
      {
        ownerBotId: 'docs',
        chatId: DOCS_THREAD,
        source: { kind: 'thread', title: null },
        title: 'Tracked',
        status: 'working',
        links: []
      },
      { kind: 'bot', botId: 'docs', chatId: DOCS_THREAD }
    )
    const itemNo = String(items.get(item.uid)!.number)

    await mail.send(WORKSPACE_A, { to: 'bot:Docs', type: 'handoff', subject: 'Open', item: itemNo })
    reachByChat.set(DOCS_THREAD, { kind: 'closed' })
    await mail.send(WORKSPACE_A, {
      to: 'bot:Docs',
      type: 'handoff',
      subject: 'Closed',
      item: itemNo
    })
    await mail.send(WORKSPACE_A, { to: 'bot:Docs', type: 'status', subject: 'FYI' })
    await expect(
      mail.send(DOCS_CHAT, { to: 'bot:Docs', type: 'handoff', subject: 'Self' })
    ).rejects.toThrow(/already in that chat/)

    peerScope.mockResolvedValue({
      group: { id: 'group-1' },
      source: { sessionId: RANGER_GROUP },
      target: { sessionId: DOCS_GROUP },
      rootRequestId: 'root-1',
      rootSequence: 1,
      operationId: 'op-1',
      originalHumanInstruction: 'ship it'
    })
    await expect(
      mail.send(RANGER_GROUP, { to: 'bot:Docs', type: 'handoff', subject: 'Home', chat: 'home' })
    ).rejects.toThrow(/without --chat home/)
    await mail.send(RANGER_GROUP, { to: 'bot:Docs', type: 'handoff', subject: 'Bare' })
    await mail.send(RANGER_GROUP, {
      to: 'bot:Docs',
      type: 'handoff',
      subject: 'Item',
      item: itemNo
    })
    peerScope.mockResolvedValue(null)

    await harness.call(
      'orchestration.send',
      { from: 'cli_script', to: 'bot:Docs', type: 'question', subject: 'Script' },
      { runtime: mail.runtime }
    )
    await deliverPeerMailToBot(
      mail.runtime,
      {
        conversationId: 'conv-peer-1',
        messageId: 'msg-peer-1',
        senderLabel: 'Remote:Agent',
        to: 'bot:Docs',
        subject: 'Remote',
        body: 'Hi',
        type: 'question'
      },
      'peer-fp-1',
      undefined,
      null
    )

    expect(startBotSession).not.toHaveBeenCalled()
    expect(delivered()).toEqual([
      `orca_session_id:${DOCS_THREAD}`,
      `orca_session_id:${DOCS_CHAT}`,
      `orca_session_id:${DOCS_CHAT}`,
      `orca_session_id:${DOCS_GROUP}`,
      `orca_session_id:${DOCS_GROUP}`,
      `orca_session_id:${DOCS_CHAT}`,
      `orca_session_id:${DOCS_CHAT}`
    ])
    expect(mail.db.db.prepare('SELECT COUNT(*) AS n FROM bot_source_chat_bindings').get()).toEqual({
      n: 0
    })
  })

  it('recreates closed or deleted bindings, refuses unreadable or unavailable ones, and rolls back on savepoint failure', async () => {
    docs().defaultChatRouting = 'per_source_session'
    await mail.send(WORKSPACE_A, { to: 'bot:Docs', type: 'question', subject: 'Initial' })

    // Transiently unavailable and unreadable records must throw retryable errors without recreating.
    reachByChat.set(SIDE_CHAT_1, { kind: 'unavailable' })
    const unavailableErr = await mail
      .send(WORKSPACE_A, { to: 'bot:Docs', type: 'question', subject: 'Unavailable' })
      .catch((error: unknown) => error)
    expect(unavailableErr).toBeInstanceOf(OrchestrationError)
    expect(unavailableErr).toMatchObject({
      code: 'bot_chat_unavailable',
      data: { retryable: true, effectsApplied: false }
    })

    records.delete(SIDE_CHAT_1)
    unreadable.add(SIDE_CHAT_1)
    const unreadableErr = await mail
      .send(WORKSPACE_A, { to: 'bot:Docs', type: 'question', subject: 'Unreadable' })
      .catch((error: unknown) => error)
    expect(unreadableErr).toMatchObject({
      code: 'bot_chat_unavailable',
      data: { retryable: true, effectsApplied: false }
    })
    unreadable.delete(SIDE_CHAT_1)
    records.set(SIDE_CHAT_1, botChat('Side 1', SIDE_CHAT_1).record)

    // Confirmed closed -> rebind to SIDE_CHAT_2; confirmed deleted -> rebind to SIDE_CHAT_3.
    reachByChat.set(SIDE_CHAT_1, { kind: 'closed' })
    await mail.send(WORKSPACE_A, { to: 'bot:Docs', type: 'question', subject: 'After close' })
    expect(binding(`session:${WORKSPACE_A}`)).toBe(SIDE_CHAT_2)

    records.delete(SIDE_CHAT_2)
    reachByChat.set(SIDE_CHAT_2, { kind: 'unavailable' })
    await mail.send(WORKSPACE_A, { to: 'bot:Docs', type: 'question', subject: 'After delete' })
    expect(binding(`session:${WORKSPACE_A}`)).toBe(SIDE_CHAT_3)

    // Savepoint rollback leaves neither a stale binding nor a delivered message.
    const realUpsert = mail.db.upsertBotSourceChatBinding.bind(mail.db)
    let wroteInsideSavepoint = false
    vi.spyOn(mail.db, 'upsertBotSourceChatBinding').mockImplementationOnce((key, chatId) => {
      realUpsert(key, chatId)
      wroteInsideSavepoint = mail.db.getBotSourceChatBinding(key) === chatId
      throw new Error('savepoint_abort')
    })
    await expect(
      mail.send(WORKSPACE_B, { to: 'bot:Docs', type: 'question', subject: 'Abort' })
    ).rejects.toThrow('savepoint_abort')
    expect(wroteInsideSavepoint).toBe(true)
    expect(closeBotSession).toHaveBeenCalledWith(SIDE_CHAT_UNBOUND)
    expect(binding(`session:${WORKSPACE_B}`)).toBeUndefined()
  })

  it('routes bots.items.add through per_source_session, binds terminal panes, and restricts bots.update to owner', async () => {
    docs().defaultChatRouting = 'per_source_session'
    const rangerCtx: RpcContext = {
      runtime: mail.runtime,
      orchestrationCaller: caller(RANGER_THREAD)
    }

    const sideItem = await addItem({ title: 'Side item', forBot: 'Docs' }, rangerCtx)
    const homeItem = await addItem({ title: 'Home item', forBot: 'Docs', chat: 'home' }, rangerCtx)
    expect(items.get(sideItem.item.uid)?.chatId).toBe(SIDE_CHAT_1)
    expect(items.get(homeItem.item.uid)?.chatId).toBe(DOCS_CHAT)
    expect(binding(`session:${RANGER_THREAD}`)).toBe(SIDE_CHAT_1)

    await harness.call(
      'orchestration.send',
      { from: 'term_coord', to: 'bot:Docs', type: 'question', subject: 'Pane 1' },
      { runtime: mail.runtime }
    )
    expect(binding(`pane:${COORDINATOR_PANE_KEY}`)).toBe(SIDE_CHAT_2)

    const updateSpy = vi
      .spyOn(mail.runtime.bots, 'update')
      .mockImplementation(async (_id, edit) => {
        const current = docs()
        const updates = typeof edit === 'function' ? edit(current) : edit
        return updates ? applyBotUpdates(current, updates) : current
      })
    await expect(
      updateBot(
        { botId: 'docs', updates: { defaultChatRouting: 'home' } },
        { runtime: mail.runtime, caller: { kind: 'local-cli' } }
      )
    ).rejects.toThrow(/Only the owner can change default chat routing/)
    await expect(
      updateBot(
        { botId: 'docs', updates: { defaultChatRouting: 'home' } },
        {
          runtime: mail.runtime,
          callerScope: { kind: 'bot-share', botId: 'docs', accountId: 'acc-1' }
        }
      )
    ).rejects.toThrow(/Only the owner can change default chat routing/)
    expect(updateSpy).not.toHaveBeenCalled()

    const updated = await updateBot(
      { botId: 'docs', updates: { defaultChatRouting: 'home' } },
      { runtime: mail.runtime }
    )
    expect(updated.bot.defaultChatRouting).toBe('home')
  })

  it('opens a fresh side chat per request in new mode, keeps dedupe and overrides, and exempts status/self/group', async () => {
    docs().defaultChatRouting = 'new'
    journals[WORKSPACE_A] = runningTurnItems({
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: 'turn new' }]
    })
    const firstNew = { to: 'bot:Docs', type: 'question', subject: 'N1', body: 'Body 1' }
    await mail.send(WORKSPACE_A, firstNew)
    const dupNew = await mail.sent(WORKSPACE_A, firstNew)
    await mail.send(WORKSPACE_A, { to: 'bot:Docs', type: 'handoff', subject: 'N2', body: 'Body 2' })
    await mail.send(WORKSPACE_A, {
      to: 'bot:Docs',
      type: 'question',
      subject: 'Home override',
      chat: 'home'
    })
    await mail.send(WORKSPACE_A, {
      to: 'bot:Docs',
      type: 'question',
      subject: 'Named override',
      chat: DOCS_THREAD
    })
    await mail.send(WORKSPACE_A, { to: 'bot:Docs', type: 'status', subject: 'FYI' })
    await expect(
      mail.send(DOCS_CHAT, { to: 'bot:Docs', type: 'handoff', subject: 'Self' })
    ).rejects.toThrow(/already in that chat/)

    peerScope.mockResolvedValue({
      group: { id: 'group-1' },
      source: { sessionId: RANGER_GROUP },
      target: { sessionId: DOCS_GROUP },
      rootRequestId: 'root-2',
      rootSequence: 1,
      operationId: 'op-2',
      originalHumanInstruction: 'ship it'
    })
    await mail.send(RANGER_GROUP, { to: 'bot:Docs', type: 'handoff', subject: 'Group bare' })
    peerScope.mockResolvedValue(null)

    const rangerCtx: RpcContext = {
      runtime: mail.runtime,
      orchestrationCaller: caller(RANGER_THREAD)
    }
    const itemInNew = await addItem({ title: 'New mode item', forBot: 'Docs' }, rangerCtx)

    expect(dupNew.duplicate).toBe(true)
    expect(startBotSession).toHaveBeenCalledTimes(3)
    expect(items.get(itemInNew.item.uid)?.chatId).toBe(SIDE_CHAT_3)
    expect(delivered()).toEqual([
      `orca_session_id:${SIDE_CHAT_1}`,
      `orca_session_id:${SIDE_CHAT_2}`,
      `orca_session_id:${DOCS_CHAT}`,
      `orca_session_id:${DOCS_THREAD}`,
      `orca_session_id:${DOCS_CHAT}`,
      `orca_session_id:${DOCS_GROUP}`,
      `orca_session_id:${SIDE_CHAT_3}`
    ])
    expect(mail.db.db.prepare('SELECT COUNT(*) AS n FROM bot_source_chat_bindings').get()).toEqual({
      n: 0
    })

    // Anonymous CLI and paired-server mail also open fresh side chats in new mode.
    await harness.call(
      'orchestration.send',
      { from: 'cli_script', to: 'bot:Docs', type: 'question', subject: 'Anon new' },
      { runtime: mail.runtime }
    )
    expect(startBotSession).toHaveBeenCalledTimes(4)
  })
})
