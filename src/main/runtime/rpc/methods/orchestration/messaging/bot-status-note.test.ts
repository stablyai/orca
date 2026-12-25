import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { handOverCoordinatorChatRuns } from '../../../../orchestration/db/runs/run-coordinator-handover'
import { BotItemsStore } from '../../../../../bots/bot-items-store'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import type { RpcContext } from '../../../core'
import { BOT_REQUEST_OUTCOME_METHOD } from '../../bots-request-outcome'
import type * as RecipientRouting from './recipient-routing'
import {
  caller,
  DOCS_CHAT,
  memoryBotItemsRemote,
  RANGER_CHAT,
  RANGER_THREAD,
  sessionsOf,
  setupBotMail,
  withChat
} from './bot-recipient.test-fixture'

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

const RANGER = { kind: 'bot', botId: 'ranger', chatId: RANGER_THREAD } as const
const RANGER_HOME_ADDRESS = `orca_session_id:${RANGER_THREAD}`
const RANGER_CHAT_ADDRESS = `orca_session_id:${RANGER_CHAT}`
const RANGER_THIRD_CHAT = '55555555-5555-4555-8555-555555555555'

describe('a bot status to another bot is recorded on its item, not delivered', () => {
  const harness = createOrchestrationRpcHarness()
  let mail: ReturnType<typeof setupBotMail>
  let items: BotItemsStore

  beforeEach(() => {
    mail = setupBotMail(harness)
    sessionsOf.ranger!.push(RANGER_THIRD_CHAT)
    mail.bots[0]!.chatSessionId = RANGER_THREAD
    withChat.mockImplementation((botId, _of, work) =>
      work(botId === 'ranger' ? RANGER_THREAD : DOCS_CHAT)
    )
    items = BotItemsStore.open(':memory:')
    vi.spyOn(mail.runtime.botItems, 'store').mockReturnValue(memoryBotItemsRemote(items))
    vi.spyOn(mail.runtime.botItems, 'chatRootOf').mockImplementation((id) => id)
  })
  afterEach(() => {
    sessionsOf.ranger!.pop()
    items.dispose()
    vi.restoreAllMocks()
    harness.cleanup()
  })

  const addItem = (title: string) =>
    items.add(
      {
        ownerBotId: 'ranger',
        chatId: RANGER_THREAD,
        source: { kind: 'thread', title: null },
        title,
        status: 'working',
        links: []
      },
      RANGER
    )
  const messageCount = () => mail.db.db.prepare('SELECT COUNT(*) AS n FROM messages').get()
  const comments = (uid: string) =>
    items.events(uid, 0, 50).filter((event) => event.kind === 'commented')

  it.each([
    ['another bot', 'bot:Docs'],
    ["the bot's own other chat", `orca_session_id:${RANGER_CHAT}`]
  ])('to %s: no message, no wake, a note on the item, a receipt naming it', async (_, to) => {
    const { uid } = addItem('Fix the install docs')
    const number = items.get(uid)!.number
    const receipt = await mail.sent(RANGER_THREAD, { to, type: 'status', body: 'PR is up' })

    expect(messageCount()).toEqual({ n: 0 })
    expect(mail.runtime.notifyMessageArrived).not.toHaveBeenCalled()
    expect(comments(uid)).toHaveLength(1)
    expect(comments(uid)[0]!.data.text).toContain('PR is up')
    expect(receipt.recorded).toEqual({ item: number, bot: 'Ranger' })
  })

  it('refuses, naming the items, when the chat has several open items or none', async () => {
    await expect(
      mail.send(RANGER_THREAD, { to: 'bot:Docs', type: 'status', body: 'b' })
    ).rejects.toThrow(
      /No open item.*--type question or --type handoff.*orchestration reply --id <msg>.*--item <n>.*orca bot item comment/
    )
    const first = items.get(addItem('One').uid)!.number
    const second = items.get(addItem('Two').uid)!.number
    await expect(
      mail.send(RANGER_THREAD, { to: 'bot:Docs', type: 'status', body: 'b' })
    ).rejects.toThrow(
      new RegExp(
        `${second} \\(Two\\), ${first} \\(One\\).*orchestration reply --id <msg>.*send it again once, with --item <n>`
      )
    )
    expect(messageCount()).toEqual({ n: 0 })
    expect(mail.runtime.notifyMessageArrived).not.toHaveBeenCalled()
  })

  it("records on the sender's own item that --item names, with no wake", async () => {
    const { uid } = addItem('Mine')
    addItem('Other')
    const number = items.get(uid)!.number
    const receipt = await mail.sent(RANGER_THREAD, {
      to: 'bot:Docs',
      type: 'status',
      item: String(number),
      body: 'b'
    })
    expect(receipt.recorded).toEqual({ item: number, bot: 'Ranger' })
    expect(comments(uid)).toHaveLength(1)
    expect(messageCount()).toEqual({ n: 0 })
    expect(mail.runtime.notifyMessageArrived).not.toHaveBeenCalled()
  })

  it('skips closed items and keeps the same-chat refusal', async () => {
    const closed = addItem('Done already').uid
    items.close(closed, 'done', undefined, RANGER)
    const { uid } = addItem('Still open')
    await mail.send(RANGER_THREAD, { to: 'bot:Docs', type: 'status', body: 'b' })
    expect(comments(uid)).toHaveLength(1)
    expect(comments(closed)).toHaveLength(0)

    await expect(
      mail.send(RANGER_THREAD, {
        to: `orca_session_id:${RANGER_THREAD}`,
        type: 'status',
        body: 'b'
      })
    ).rejects.toThrow(/already in that chat/)
    expect(comments(uid)).toHaveLength(1)
  })

  it.each(['question', 'handoff'])('a %s still lands as mail and wakes the bot', async (type) => {
    addItem('Fix the install docs')
    await mail.send(RANGER_THREAD, { to: 'bot:Docs', type, body: 'b' })

    expect(messageCount()).toEqual({ n: 1 })
    expect(mail.runtime.notifyMessageArrived).toHaveBeenCalledTimes(1)
  })

  it('refuses a status to a bot waiting on an ask from a non-home chat', async () => {
    mail.bots[0]!.chatSessionId = RANGER_CHAT
    const asked = await mail.sent(RANGER_THREAD, { to: 'bot:Docs', type: 'question', body: 'b' })
    // An immediate acceptance doesn't end the wait for the result.
    await mail.reply(DOCS_CHAT, { id: asked.message.id, body: 'on it' })
    await expect(
      mail.send(DOCS_CHAT, { to: 'bot:Ranger', type: 'status', subject: 'PR is ready' })
    ).rejects.toThrow(`reply --id ${asked.message.id}`)
    expect(messageCount()).toEqual({ n: 2 })
    expect(mail.runtime.notifyMessageArrived).toHaveBeenCalledTimes(2)
  })

  it('allows a status after a worker ask to its bot was answered', async () => {
    const { uid } = items.add(
      {
        ownerBotId: 'docs',
        chatId: DOCS_CHAT,
        source: { kind: 'thread', title: null },
        title: 'Ship the fix',
        status: 'working',
        links: []
      },
      { kind: 'bot', botId: 'docs', chatId: DOCS_CHAT }
    )
    mail.bots[0]!.chatSessionId = RANGER_CHAT
    const asked = await mail.sent(RANGER_THREAD, { to: 'bot:Docs', type: 'question', body: 'b' })
    // The same message shape a worker's send stores.
    mail.db.db
      .prepare(
        'UPDATE bot_requests SET record = json_patch(record, \'{"fromWorker":true}\') WHERE message_id = ?'
      )
      .run(asked.message.id)
    const status = { to: 'bot:Ranger', type: 'status', subject: 'PR is ready', body: 'done' }
    await expect(mail.sent(DOCS_CHAT, status)).rejects.toMatchObject({ code: 'bot_ask_waiting' })
    await mail.reply(DOCS_CHAT, { id: asked.message.id, body: 'answer' })

    const receipt = await mail.sent(DOCS_CHAT, status)
    expect(receipt.recorded).toBeDefined()
    expect(comments(uid)).toHaveLength(1)
    expect(messageCount()).toEqual({ n: 2 })
  })

  it('requires a reply to an accepted question from a sibling chat and wakes that asker once', async () => {
    const { uid } = addItem('Fix the install docs')
    const asked = await mail.sent(RANGER_CHAT, {
      to: RANGER_HOME_ADDRESS,
      type: 'question',
      body: 'Is the fix ready?'
    })
    const id = asked.message.id
    await mail.reply(RANGER_THREAD, { id, body: 'on it' })
    expect(wakesOf(RANGER_CHAT_ADDRESS)).toBe(1)

    const status = { to: RANGER_CHAT_ADDRESS, type: 'status', subject: 'The fix is ready' }
    await expect(mail.send(RANGER_THREAD, status)).rejects.toMatchObject({
      code: 'bot_ask_waiting',
      message: expect.stringMatching(new RegExp(`reply --id ${id}.*--type handoff`))
    })
    expect(comments(uid)).toHaveLength(0)
    expect(messageCount()).toEqual({ n: 2 })
    expect(wakesOf(RANGER_CHAT_ADDRESS)).toBe(1)

    await mail.reply(RANGER_THREAD, { id, body: 'The fix is ready' })
    expect(messageCount()).toEqual({ n: 3 })
    expect(wakesOf(RANGER_CHAT_ADDRESS)).toBe(2)
    expect(outcomeOf(id)).toMatchObject({ outcome: 'answered', answer: 'The fix is ready' })
  })

  /** A worker started from Ranger's home chat; its handle. */
  const startWorker = () => {
    const { db, runtime } = mail
    const run = db.createRun({
      objective: 'Check the install docs',
      coordinatorHandle: 'term_coord',
      coordinatorPaneKey: harness.coordinatorPaneKey
    })
    const { dispatch } = db.createStartingWorkerDispatch({
      taskSpec: 'Check the install docs',
      taskRunId: run.id,
      creator: { kind: 'session', orcaSessionId: caller(RANGER_THREAD).orcaSessionId },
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
    return handle
  }

  // A worker's would reach the chat that started it as plain mail, without the item.
  it.each([
    ["to its bot's other chat", RANGER_CHAT, 'bot:Ranger', 'status'],
    ['about its own item to another bot', RANGER_THREAD, 'bot:Docs', 'status'],
    ['from a worker to the chat that started it', null, 'bot:Ranger', 'status'],
    ['sent without a type', RANGER_CHAT, 'bot:Ranger', undefined]
  ])('refuses --item with --chat for a status %s', async (_, from, to, type) => {
    const { uid } = addItem('Fix the install docs')
    const item = String(items.get(uid)!.number)
    const params = { to, type, subject: 'FYI', item, chat: RANGER_THREAD }
    const sent = from
      ? mail.send(from, params)
      : harness.call(
          'orchestration.send',
          { ...params, from: startWorker() },
          { runtime: mail.runtime }
        )
    await expect(sent).rejects.toThrow('only --type question and --type handoff take the two')
    expect(comments(uid)).toEqual([])
    expect(messageCount()).toEqual({ n: 0 })
  })

  it("keeps a worker's status passive while its creator owes a sibling chat a reply", async () => {
    const { uid } = addItem('Fix the install docs')
    await mail.send(RANGER_CHAT, {
      to: RANGER_HOME_ADDRESS,
      type: 'question',
      body: 'Is it ready?'
    })
    const handle = startWorker()

    await expect(
      harness.call(
        'orchestration.send',
        { from: handle, to: RANGER_CHAT_ADDRESS, type: 'status', subject: 'FYI' },
        { runtime: mail.runtime }
      )
    ).resolves.toMatchObject({ recorded: { item: items.get(uid)!.number, bot: 'Ranger' } })
    expect(messageCount()).toEqual({ n: 1 })
    expect(wakesOf(RANGER_CHAT_ADDRESS)).toBe(0)
  })

  it("records a worker's status to a bot its creator owes an answer, and still holds the creator's", async () => {
    const { uid } = addItem('Fix the install docs')
    await mail.send(DOCS_CHAT, { to: 'bot:Ranger', type: 'handoff', body: 'b' })
    const handle = startWorker()

    await expect(
      harness.call(
        'orchestration.send',
        { from: handle, to: 'bot:Docs', type: 'status', subject: 'FYI' },
        { runtime: mail.runtime }
      )
    ).resolves.toMatchObject({ recorded: { item: items.get(uid)!.number, bot: 'Ranger' } })
    await expect(
      mail.send(RANGER_THREAD, { to: 'bot:Docs', type: 'status', subject: 'FYI' })
    ).rejects.toMatchObject({ code: 'bot_ask_waiting' })
    expect(comments(uid)).toHaveLength(1)
  })

  it('only names a question between the two chats involved in the status', async () => {
    const otherAddress = `orca_session_id:${RANGER_THIRD_CHAT}`
    const { uid } = addItem('Fix the install docs')
    const asked = await mail.sent(RANGER_CHAT, {
      to: RANGER_HOME_ADDRESS,
      type: 'question',
      body: 'Is my fix ready?'
    })
    await mail.sent(RANGER_THREAD, { to: otherAddress, type: 'status', subject: 'FYI' })
    expect(wakesOf(otherAddress)).toBe(0)
    await mail.sent(RANGER_THIRD_CHAT, {
      to: RANGER_HOME_ADDRESS,
      type: 'question',
      body: 'Can you check my branch?'
    })
    await mail.sent(RANGER_CHAT, {
      to: otherAddress,
      type: 'question',
      body: 'Does it build on Windows?'
    })
    await expect(
      mail.send(RANGER_THREAD, { to: RANGER_CHAT_ADDRESS, type: 'status' })
    ).rejects.toThrow(`reply --id ${asked.message.id}`)
    expect(comments(uid)).toHaveLength(1)
    expect(messageCount()).toEqual({ n: 3 })
  })

  it('requires a reply to a sibling question to the Run this chat coordinates, and wakes the asker', async () => {
    const { uid } = addItem('Fix the install docs')
    const run = mail.db.createRun({
      objective: 'Review the docs',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: caller(RANGER_THREAD).orcaSessionId
    })
    const asked = await mail.sent(RANGER_CHAT, {
      to: `run:${run.id}`,
      type: 'question',
      body: 'Are the docs ready?'
    })
    const id = asked.message.id
    await expect(
      mail.send(RANGER_THREAD, { to: RANGER_CHAT_ADDRESS, type: 'status', subject: 'Ready' })
    ).rejects.toThrow(`reply --id ${id}`)
    expect(comments(uid)).toHaveLength(0)

    await mail.reply(RANGER_THREAD, { id, body: 'The docs are ready' })
    expect(wakesOf(RANGER_CHAT_ADDRESS)).toBe(1)
    expect(outcomeOf(id)).toMatchObject({ outcome: 'answered', answer: 'The docs are ready' })
  })

  it("does not suggest the new coordinator's question to the chat that handed over its Run", async () => {
    const { uid } = addItem('Fix the install docs')
    const oldCoordinator = caller(RANGER_THREAD).orcaSessionId
    const newCoordinator = caller(RANGER_THIRD_CHAT).orcaSessionId
    const run = mail.db.createRun({
      objective: 'Review the docs',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: oldCoordinator
    })
    expect(handOverCoordinatorChatRuns(mail.db, oldCoordinator, newCoordinator)).toBe(true)
    const runAddress = `run:${run.id}`
    const asked = await mail.sent(RANGER_CHAT, {
      to: runAddress,
      type: 'question',
      body: 'Are the docs ready?'
    })
    expect(mail.db.getMessageById(asked.message.id)?.to_handle).toBe(runAddress)
    await mail.sent(RANGER_THREAD, { to: RANGER_CHAT_ADDRESS, type: 'status', subject: 'FYI' })
    expect(comments(uid)).toHaveLength(1)
    expect(messageCount()).toEqual({ n: 1 })
    expect(wakesOf(RANGER_CHAT_ADDRESS)).toBe(0)

    await expect(
      mail.send(RANGER_THIRD_CHAT, { to: RANGER_CHAT_ADDRESS, type: 'status', subject: 'FYI' })
    ).rejects.toThrow(`reply --id ${asked.message.id}`)
  })

  it("keeps status passive after the sibling question's item is canceled", async () => {
    const olderItem = addItem('Release docs').uid
    const newerItem = addItem('Install docs').uid
    const noteItem = addItem('Changelog').uid
    const ask = (uid: string, body: string) =>
      mail.sent(RANGER_CHAT, {
        to: 'bot:Ranger',
        type: 'question',
        item: String(items.get(uid)!.number),
        body
      })
    const older = await ask(olderItem, 'Are the release docs ready?')
    await ask(newerItem, 'Do the install docs include updates?')
    const newer = await ask(newerItem, 'Are the install docs ready?')
    const status = { to: RANGER_CHAT_ADDRESS, type: 'status', subject: 'FYI' }
    await expect(mail.send(RANGER_THREAD, status)).rejects.toThrow(`reply --id ${newer.message.id}`)

    items.close(newerItem, 'canceled', 'No longer needed', RANGER)
    await expect(mail.send(RANGER_THREAD, status)).rejects.toThrow(`reply --id ${older.message.id}`)

    items.close(olderItem, 'canceled', 'No longer needed', RANGER)
    await mail.sent(RANGER_THREAD, status)
    expect(comments(noteItem)).toHaveLength(1)
    expect(messageCount()).toEqual({ n: 3 })
    expect(wakesOf(RANGER_CHAT_ADDRESS)).toBe(0)
  })

  it('finds a peer bot ask the coordinator mail trigger stored as run:<id>', async () => {
    const asked = await mail.sent(RANGER_THREAD, { to: 'bot:Docs', type: 'handoff', body: 'b' })
    const run = mail.db.createRun({
      objective: 'Docs chat run',
      coordinatorHandle: 'term_docs',
      coordinatorPaneKey: null
    })
    mail.db.rememberRunCoordinatorHandle(run.id, `orca_session_id:${DOCS_CHAT}`)
    mail.db.db
      .prepare('UPDATE messages SET to_handle = ?, run_id = ? WHERE id = ?')
      .run(`run:${run.id}`, run.id, asked.message.id)
    await expect(
      mail.send(DOCS_CHAT, { to: 'bot:Ranger', type: 'status', subject: 'done' })
    ).rejects.toThrow(`reply --id ${asked.message.id}`)
  })

  // Docs's own item, which Ranger's handoff names with --item and Docs records its status on.
  const addDocsItem = (title: string) =>
    items.add(
      {
        ownerBotId: 'docs',
        chatId: DOCS_CHAT,
        source: { kind: 'thread', title: null },
        title,
        status: 'working',
        links: []
      },
      { kind: 'bot', botId: 'docs', chatId: DOCS_CHAT }
    )

  it('an ask about an item stops waiting once the item is closed', async () => {
    const { uid } = addDocsItem('Install docs')
    const other = addDocsItem('Changelog').uid
    const number = items.get(uid)!.number
    await mail.send(RANGER_THREAD, {
      to: 'bot:Docs',
      type: 'handoff',
      item: String(number),
      body: 'b'
    })
    items.close(uid, 'done', undefined, { kind: 'bot', botId: 'docs', chatId: DOCS_CHAT })
    await mail.sent(DOCS_CHAT, {
      to: 'bot:Ranger',
      type: 'status',
      item: String(items.get(other)!.number),
      subject: 'done'
    })
    expect(comments(other)).toHaveLength(1)
  })

  it('a status about another item than the waiting ask is recorded, not refused', async () => {
    const asked = addDocsItem('Install docs')
    const other = addDocsItem('Changelog')
    await mail.send(RANGER_THREAD, {
      to: 'bot:Docs',
      type: 'question',
      item: String(items.get(asked.uid)!.number),
      body: 'b'
    })
    const status = { to: 'bot:Ranger', type: 'status', subject: 'shipped' }
    await expect(
      mail.send(DOCS_CHAT, { ...status, item: String(items.get(asked.uid)!.number) })
    ).rejects.toThrow('reply --id')
    await mail.sent(DOCS_CHAT, { ...status, item: String(items.get(other.uid)!.number) })
    expect(comments(other.uid)).toHaveLength(1)
  })

  it('keeps an accepted handoff open: the later result reply wakes the asker again', async () => {
    const asked = await mail.sent(RANGER_THREAD, { to: 'bot:Docs', type: 'handoff', body: 'b' })
    await mail.reply(DOCS_CHAT, { id: asked.message.id, body: 'accepted' })
    await mail.reply(DOCS_CHAT, { id: asked.message.id, body: 'done: PR #42 is ready' })

    expect(messageCount()).toEqual({ n: 3 })
    expect(mail.runtime.notifyMessageArrived).toHaveBeenCalledTimes(3)
    expect(mail.db.getBotRequestOutcome(asked.message.id)).toBe('answered')
    // The owner's card shows the result, not the acceptance.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only these context fields.
    const context = { runtime: mail.runtime, caller: { kind: 'desktop' } } as unknown as RpcContext
    expect(
      BOT_REQUEST_OUTCOME_METHOD.handler({ messageId: asked.message.id }, context)
    ).toMatchObject({ answer: 'done: PR #42 is ready' })
  })

  // Wakes of the asker's chat for the mail with this id: the asker gets a new turn for it.
  const wakesOf = (handle: string) =>
    vi.mocked(mail.runtime.notifyMessageArrived).mock.calls.filter(([to]) => to === handle).length
  const outcomeOf = (messageId: string) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only these context fields.
    BOT_REQUEST_OUTCOME_METHOD.handler({ messageId }, {
      runtime: mail.runtime,
      caller: { kind: 'desktop' }
    } as unknown as RpcContext)
  // The first reply Orca stored to that ask: where it went and which thread it is on.
  const replyTo = (askId: string) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: both columns are TEXT.
    mail.db.db
      .prepare('SELECT to_handle, thread_id FROM messages WHERE reply_to = ? ORDER BY sequence')
      .get(askId) as { to_handle: string; thread_id: string }

  it('keeps two open asks apart: a refusal names its own ask, and each closes only on its own result', async () => {
    const question = await mail.sent(RANGER_THREAD, { to: 'bot:Docs', type: 'question', body: 'q' })
    const handoff = await mail.sent(RANGER_THREAD, { to: 'bot:Docs', type: 'handoff', body: 'h' })
    await mail.reply(DOCS_CHAT, { id: question.message.id, body: 'yes, Windows too' })
    const qReply = replyTo(question.message.id)
    const asker = qReply.to_handle
    expect(qReply.thread_id).toBe(question.message.id)
    expect(mail.db.getBotRequestOutcome(handoff.message.id)).toBeNull()
    expect(outcomeOf(handoff.message.id)).toMatchObject({ outcome: null, answer: null })

    // The refusal names the open handoff it would answer, never the answered question's thread.
    await expect(
      mail.send(DOCS_CHAT, { to: 'bot:Ranger', type: 'status', subject: 'done' })
    ).rejects.toThrow(`reply --id ${handoff.message.id}`)

    const wakes = wakesOf(asker)
    await mail.reply(DOCS_CHAT, { id: handoff.message.id, body: 'done: PR #42' })
    expect(wakesOf(asker)).toBe(wakes + 1)
    expect(outcomeOf(question.message.id)).toMatchObject({ answer: 'yes, Windows too' })
    expect(outcomeOf(handoff.message.id)).toMatchObject({
      outcome: 'answered',
      answer: 'done: PR #42'
    })
  })

  it('a result sent twice: the first wakes the asker, the outcome is recorded once, and the card shows one result', async () => {
    const asked = await mail.sent(RANGER_THREAD, { to: 'bot:Docs', type: 'handoff', body: 'h' })
    await mail.reply(DOCS_CHAT, { id: asked.message.id, body: 'done: PR #42' })
    const asker = replyTo(asked.message.id).to_handle
    expect(wakesOf(asker)).toBe(1)
    expect(mail.db.getBotRequestOutcome(asked.message.id)).toBe('answered')

    await mail.reply(DOCS_CHAT, { id: asked.message.id, body: 'done: PR #42' })
    expect(mail.db.getBotRequestOutcome(asked.message.id)).toBe('answered')
    expect(outcomeOf(asked.message.id)).toMatchObject({
      outcome: 'answered',
      answer: 'done: PR #42'
    })
  })

  it('a reply to a question still wakes the asker', async () => {
    const asked = await mail.sent(RANGER_THREAD, { to: 'bot:Docs', type: 'question', body: 'b' })
    await mail.reply(DOCS_CHAT, { id: asked.message.id, body: 'yes' })

    expect(messageCount()).toEqual({ n: 2 })
    expect(mail.runtime.notifyMessageArrived).toHaveBeenCalledTimes(2)
  })
})
