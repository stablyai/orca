import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { agentSessionConversationView } from '../../../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { BotItemsStore } from '../../../../../bots/bot-items-store'
import {
  BOT_ITEMS_OPS,
  callBotItemsOp,
  type BotItemsRemote
} from '../../../../../bots/bot-items-ops'
import type { StructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { agentSessionRecordFixture } from '../../../../../native-chat/testing/agent-session-record-test-fixture'
import { sendBotItemMail } from '../../bots-items-mail'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import {
  caller,
  DOCS_CHAT,
  journals,
  message,
  RANGER_CHAT,
  RANGER_THREAD,
  setupBotMail,
  startBotSession,
  withChat
} from './bot-recipient.test-fixture'

vi.mock(
  '../../../../../bots/bot-session-tabs',
  async () => (await import('./bot-recipient.test-fixture')).botSessionTabsMock
)
vi.mock('../../../../../bots/bot-chat-session', async () => {
  const { botChatSessionMock, RANGER_THREAD } = await import('./bot-recipient.test-fixture')
  return {
    ...botChatSessionMock,
    runtimeBotChats: () => ({
      ...botChatSessionMock.runtimeBotChats(),
      ensure: async () => RANGER_THREAD
    })
  }
})
vi.mock(
  '../../../../../bots/bot-chat-mail-hold',
  async () => (await import('./bot-recipient.test-fixture')).botChatMailHoldMock
)
vi.mock(
  '../../../../../bots/bot-chat-status-line',
  async () => (await import('./bot-recipient.test-fixture')).botChatStatusLineMock
)

const HOME = caller(RANGER_THREAD)
const WORK = caller(RANGER_CHAT)
const OWNER = { kind: 'owner' } as const
const BOT = { kind: 'bot', botId: 'ranger', chatId: HOME.sessionId } as const

describe('handing an item to a new chat', () => {
  const harness = createOrchestrationRpcHarness()
  const records = new Map<string, ReturnType<typeof agentSessionConversationView>>()
  let mail: ReturnType<typeof setupBotMail>
  let items: BotItemsStore
  let uid: string
  let directory: string
  let itemPath: string

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'orca-item-handoff-'))
    itemPath = join(directory, 'items.sqlite')
    mail = setupBotMail(harness, join(directory, 'orchestration.sqlite'))
    const ranger = mail.bots[0]!
    ranger.chatSessionId = HOME.sessionId
    ranger.folderWorkspaceId = 'ranger-home'
    withChat.mockImplementation((botId, work) =>
      work(botId === ranger.id ? HOME.sessionId : DOCS_CHAT)
    )
    for (const sessionId of [HOME.sessionId, WORK.sessionId, DOCS_CHAT]) {
      const bot = sessionId === DOCS_CHAT ? mail.bots[1]! : ranger
      records.set(
        sessionId,
        agentSessionConversationView(
          agentSessionRecordFixture({
            sessionId,
            location: { workspaceId: folderWorkspaceKey(bot.folderWorkspaceId) }
          })
        )
      )
    }
    const host = {
      deps: {
        store: {
          getConversation: (id: string) => records.get(id) ?? null,
          listConversations: () => [...records.values()]
        }
      },
      captureAgentStartDestination: () => null
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the routes need session records only; the chat notes have no journal attached.
    setStructuredAgentSessionHost(host as unknown as StructuredAgentSessionHost)
    items = BotItemsStore.open(itemPath)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each op calls the matching real store method across the same async interface as the DB worker.
    const remote = Object.fromEntries(
      BOT_ITEMS_OPS.map((op) => [op, async (...args: unknown[]) => callBotItemsOp(items, op, args)])
    ) as unknown as BotItemsRemote
    vi.spyOn(mail.runtime.botItems, 'store').mockReturnValue(remote)
    vi.spyOn(mail.runtime.botItems, 'chatRootOf').mockImplementation((id) => id)
    startBotSession.mockReset().mockResolvedValueOnce(WORK.sessionId)
    ;({ uid } = items.add(
      {
        ownerBotId: ranger.id,
        chatId: HOME.sessionId,
        source: { kind: 'home', title: 'Home Chat' },
        title: 'Update the install docs',
        status: 'working',
        links: []
      },
      BOT
    ))
  })

  afterEach(async () => {
    records.clear()
    setStructuredAgentSessionHost(null)
    items.dispose()
    vi.restoreAllMocks()
    harness.cleanup()
    await rm(directory, { force: true, recursive: true })
  })

  const handoff = (from = HOME.sessionId) =>
    mail.send(from, { to: 'bot:Ranger', chat: 'new', item: '1', type: 'handoff' })

  async function drainComment() {
    const [owed] = items.owedMail(0).mails
    expect(await sendBotItemMail(mail.runtime, owed!)).toBe(true)
    expect(await sendBotItemMail(mail.runtime, owed!)).toBe(true)
    items.markMailSent(owed!.changes.map(({ event }) => event.id))
  }

  it('delivers comments to the new chat and falls back once after deletion', async () => {
    await expect(handoff()).resolves.toMatchObject({ message: { to_handle: WORK.address } })
    expect(items.get(uid)).toMatchObject({
      chatId: WORK.sessionId,
      source: { kind: 'chat', title: 'update the install docs' }
    })

    items.ownerComment(uid, 'Mention Linux too.', OWNER)
    await drainComment()
    records.delete(WORK.sessionId)
    items.ownerComment(uid, 'Add an uninstall section.', OWNER)
    await drainComment()

    expect(vi.mocked(mail.runtime.notifyMessageArrived).mock.calls).toEqual([
      [WORK.address, 'handoff'],
      [WORK.address, 'status'],
      [HOME.address, 'status']
    ])
  })

  it('keeps a worker report in the Run coordinated by the new chat', async () => {
    await handoff()
    const { runtime, db } = mail
    const receipt = await harness.call(
      'orchestration.runCreate',
      { objective: 'Update the install docs', from: WORK.address },
      { runtime, orchestrationCaller: WORK }
    )
    const { run } = JSON.parse(JSON.stringify(receipt))
    const { task, dispatch } = db.createStartingWorkerDispatch({
      taskSpec: 'Check the install docs',
      taskRunId: run.id,
      creator: { kind: 'session', orcaSessionId: WORK.orcaSessionId },
      maxDepth: 10,
      startOptions: { agent: 'codex' }
    })
    const handle = 'term_worker'
    const paneKey = 'tab_worker:55555555-5555-4555-8555-555555555555'
    vi.mocked(runtime.getTerminalPaneKey).mockReturnValue(paneKey)
    db.prepareStartingWorkerAuthority({
      dispatchId: dispatch.id,
      handle,
      paneKey,
      processIncarnation: 'runtime_test:term_worker:1',
      worktreeId: 'repo_1::/tmp/wt',
      effects: [],
      setupState: 'not_applicable'
    })
    db.markWorkerDispatchReady(dispatch.id)
    const report = await harness.call(
      'orchestration.send',
      {
        from: handle,
        subject: 'Docs checked',
        body: 'Linux steps confirmed.',
        type: 'worker_done',
        payload: JSON.stringify({ taskId: task.id, dispatchId: dispatch.id, outcome: 'succeeded' })
      },
      { runtime }
    )
    expect(report).toMatchObject({ message: { to_handle: `run:${run.id}` } })
    expect(db.getRun(run.id)?.coordinator_orca_session_id).toBe(WORK.sessionId)
  })

  it('keeps an ordinary handoff addressed to the bot in Home', async () => {
    await handoff()
    await expect(
      mail.send(DOCS_CHAT, { to: 'bot:Ranger', type: 'handoff' })
    ).resolves.toMatchObject({
      message: { to_handle: HOME.address }
    })
    expect(items.get(uid)?.chatId).toBe(WORK.sessionId)
  })

  it('refuses a handoff if an owner comment changes the item while the new chat opens', async () => {
    startBotSession.mockReset().mockImplementationOnce(async () => {
      items.ownerComment(uid, 'Please wait.', OWNER)
      return WORK.sessionId
    })

    await expect(handoff()).rejects.toMatchObject({ code: 'item_changed' })
    expect(items.get(uid)?.chatId).toBe(HOME.sessionId)
    await drainComment()
    expect(vi.mocked(mail.runtime.notifyMessageArrived).mock.calls).toEqual([
      [HOME.address, 'status']
    ])
  })

  it('refuses another bot taking over the item', async () => {
    await expect(handoff(caller(DOCS_CHAT).sessionId)).rejects.toMatchObject({
      code: 'invalid_argument'
    })
    expect(items.get(uid)?.chatId).toBe(HOME.sessionId)
  })

  it('recovers the original handoff once after quitting just after the item transaction', async () => {
    const move = items.moveChat.bind(items)
    vi.spyOn(items, 'moveChat').mockImplementation((...args) => {
      move(...args)
      throw new Error('interrupted after item commit')
    })
    vi.spyOn(mail.runtime.botItems, 'sendOwedMail').mockResolvedValue(undefined)
    await expect(handoff()).rejects.toThrow('interrupted after item commit')
    expect(vi.mocked(mail.runtime.notifyMessageArrived).mock.calls).toEqual([])
    items.dispose()
    items = BotItemsStore.open(itemPath)
    const db = harness.reopenDatabase()
    const [owed] = items.owedMail(0).mails
    await expect(sendBotItemMail(mail.runtime, owed!)).resolves.toBe(true)
    await expect(sendBotItemMail(mail.runtime, owed!)).resolves.toBe(true)
    expect(db.db.prepare('SELECT to_handle, subject FROM messages').all()).toEqual([
      { to_handle: WORK.address, subject: 'update the install docs' }
    ])
    expect(items.get(uid)?.chatId).toBe(WORK.sessionId)
    expect(vi.mocked(mail.runtime.notifyMessageArrived).mock.calls).toEqual([
      [WORK.address, 'handoff']
    ])
  })

  it('refuses a transfer with an outstanding question in a connector thread', async () => {
    items.set(
      uid,
      {
        status: 'needs_you',
        askedInConversation: HOME.sessionId,
        ask: { questions: [{ prompt: 'Which edition?', options: [] }] }
      },
      BOT
    )
    await expect(handoff()).rejects.toThrow('question tied to an outside conversation')
    expect(items.get(uid)?.chatId).toBe(HOME.sessionId)
  })

  it('reports an in-flight duplicate without claiming the other handoff succeeded', async () => {
    journals[HOME.sessionId] = [message('owner-start')]
    let ready!: () => void
    let release!: () => void
    const creating = new Promise<void>((resolve) => {
      ready = resolve
    })
    const finish = new Promise<void>((resolve) => {
      release = resolve
    })
    startBotSession.mockReset().mockImplementationOnce(async () => {
      ready()
      await finish
      return WORK.sessionId
    })
    const first = handoff()
    await creating
    try {
      await expect(handoff()).rejects.toMatchObject({ code: 'delivery_in_progress' })
      items.ownerComment(uid, 'Hold for now.', OWNER)
    } finally {
      release()
    }
    await expect(first).rejects.toMatchObject({ code: 'item_changed' })
  })

  it('accepts a status on the item without waking the chat it came from', async () => {
    await handoff()
    await expect(
      mail.send(WORK.sessionId, { to: 'bot:Ranger', item: '1', type: 'status' })
    ).resolves.toMatchObject({ recorded: { item: 1 } })
    expect(vi.mocked(mail.runtime.notifyMessageArrived).mock.calls).toEqual([
      [WORK.address, 'handoff']
    ])
  })

  it('keeps the reply path when the transfer is part of answering a connector', async () => {
    mail.conversationTurn.mockImplementation((_chats, sessionId) => sessionId === HOME.sessionId)
    const sent = await mail.sent(HOME.sessionId, {
      to: 'bot:Ranger',
      chat: 'new',
      item: '1',
      type: 'handoff'
    })
    const request = JSON.parse(sent.message.payload).botRequest
    expect(request.item).toContain('This chat owns item 1.')
    expect(request.answer).toContain(`orchestration reply --id ${sent.message.id}`)
  })

  it('holds an item handoff when the bot pauses just before mail admission', async () => {
    const move = items.moveChat.bind(items)
    vi.spyOn(items, 'moveChat').mockImplementation((...args) => {
      const result = move(...args)
      mail.bots[0]!.paused = true
      return result
    })
    await expect(handoff()).rejects.toMatchObject({ code: 'bot_paused' })
    const [owed] = items.owedMail(0).mails
    await expect(sendBotItemMail(mail.runtime, owed!)).resolves.toBe(false)
    expect(vi.mocked(mail.runtime.notifyMessageArrived).mock.calls).toEqual([])
    mail.bots[0]!.paused = false
    await expect(sendBotItemMail(mail.runtime, owed!)).resolves.toBe(true)
    expect(vi.mocked(mail.runtime.notifyMessageArrived).mock.calls).toEqual([
      [WORK.address, 'handoff']
    ])
  })
})
