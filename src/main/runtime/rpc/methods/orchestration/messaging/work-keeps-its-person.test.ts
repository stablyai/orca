// Work a bot's turn starts or asks for stays for whom that turn is: its workers, their reports and
// follow-ups, and requests to other bots, whatever the chat was last asked.
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { BotRequestAsker } from '#shared/bots/access/bot-acts-for'
import type { AutomationBotTarget } from '#shared/automation-bot-target'
import {
  startedWorkIsFor,
  whomBotTurnIsFor,
  whomReadIsFor
} from '../../../../../bots/turns/bot-read-for'
import { editedFor, withWhomItIsFor } from '../../automations/runs-in-caller-chat'
import { readBotTurn } from './bot-recipient'
import { botTurnFor, runningTurnOf } from '../../../../../bots/turns/bot-turn-for'
import { BotItemsStore } from '../../../../../bots/items/bot-items-store'
import { BOT_ITEMS_WRITE_METHODS } from '../../bots/items/write-methods'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import { insertStartingDispatchContextRow } from '../../../../orchestration/db/dispatch-row-writer'
import { botRequestRecord, workerMailIsFor } from './bot-request-record'
import { structuredWorkerProcessIncarnation } from '../../../../orchestration/terminal-authority/structured-sessions/structured-worker-incarnation'
import type * as RecipientRouting from './recipient-routing'
import {
  askedBy,
  caller,
  DOCS_CHAT,
  journals,
  memoryBotItemsRemote,
  message,
  RANGER_CHAT,
  RANGER_THREAD,
  runOf,
  serveLiveChats,
  sessionsOf,
  setupBotMail,
  WORKER
} from './bot-recipient.test-fixture'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'

vi.mock(
  '../../../../../bots/chats/bot-session-tabs',
  async () => (await import('./bot-recipient.test-fixture')).botSessionTabsMock
)
vi.mock(
  '../../../../../bots/hosts/bot-structured-host',
  async () => (await import('./bot-recipient.test-fixture')).botChatSessionMock
)
vi.mock(
  '../../../../../bots/chats/bot-chat-session',
  async () => (await import('./bot-recipient.test-fixture')).botChatSessionMock
)
vi.mock(
  '../../../../../bots/chats/bot-chat-mail-hold',
  async () => (await import('./bot-recipient.test-fixture')).botChatMailHoldMock
)
vi.mock(
  '../../../../../bots/chats/bot-chat-status-line',
  async () => (await import('./bot-recipient.test-fixture')).botChatStatusLineMock
)
const addresses = vi.hoisted(() => ({ chosenByOrca: false }))
vi.mock('./recipient-routing', async (original) => {
  const actual = await original<typeof RecipientRouting>()
  const plain = (await import('./bot-recipient.test-fixture')).recipientRoutingMock(actual)
  return {
    ...plain,
    resolveReplyRecipient: (params: Parameters<typeof actual.resolveReplyRecipient>[0]) =>
      (addresses.chosenByOrca ? actual : plain).resolveReplyRecipient(params)
  }
})

const OWNER = { kind: 'owner' } as const
const DANA: BotRequestAsker = {
  kind: 'person',
  source: 'slack',
  userId: 'U_DANA',
  name: 'Dana',
  workspaceId: 'T1',
  role: 'member',
  placeKind: 'public_channel'
}
const NOT_OWNER = { kind: 'unknown', notOwner: true } as const
const typed = { typedBy: { by: 'host' } }
const fromDana = askedBy('U_DANA', 'Dana')
const fromOwner = askedBy('U_OWNER', 'Maya', 'owner')
const ownerInSlack = { kind: 'person', source: 'slack', userId: 'U_OWNER', role: 'owner' }
const onAnotherAccount = { typedBy: { by: 'device', deviceId: 'd', own: false } }
const mailed = (...ids: string[]) => ({
  from: {
    sessionId: WORKER,
    orchestration: { message: 'mail-notice', messages: ids.map((messageId) => ({ messageId })) }
  }
})

describe('work a turn starts', () => {
  const harness = createOrchestrationRpcHarness()
  let mail: ReturnType<typeof setupBotMail>

  beforeEach(() => {
    mail = setupBotMail(harness)
    serveLiveChats()
  })
  afterEach(() => {
    sessionsOf.ranger = [RANGER_THREAD, RANGER_CHAT]
    setStructuredAgentSessionHost(null)
    vi.restoreAllMocks()
    harness.cleanup()
  })

  /** One turn per body, oldest first; the last is running. */
  const turns = (sessionId: string, ...bodies: Record<string, unknown>[]) => {
    journals[sessionId] = bodies.flatMap((body, at) => {
      const item = message(`${sessionId}-m${at}`, body)
      return [
        item,
        message(`${sessionId}-t${at}`, {
          kind: 'turn',
          turnId: `p${at}`,
          state: at === bodies.length - 1 ? 'running' : 'completed',
          userItemId: item.itemId
        })
      ]
    })
  }
  const chatOf = (sessionId: string, ...actsFor: BotRequestAsker[]) =>
    mail.db.botConversationActsFor.recordBotConversationActsFor(sessionId, { actsFor })
  const context = (from: string) => ({ runtime: mail.runtime, orchestrationCaller: caller(from) })
  let run: { id: string }
  /** Ranger's running turn hands a new task to `to`, whose last one is over. */
  const start = async (from = RANGER_THREAD, to = WORKER) => {
    mail.db.db
      .prepare("UPDATE dispatch_contexts SET status = 'completed', process_incarnation = NULL")
      .run()
    run = mail.db.runs.createRun({
      objective: 'Ranger run',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: caller(from).orcaSessionId
    })
    const task = mail.db.tasks.createTask({ runId: run.id, spec: 'read the guide' })
    await harness.call(
      'orchestration.dispatch',
      { task: task.id, to: `orca_session_id:${to}`, from: `orca_session_id:${from}` },
      context(from)
    )
    return mail.db.dispatchLookup.getActiveDispatchForIdentity(`orca_session_id:${to}`)!
  }
  /** WORKER as a chat that task started, not one it was only given to. */
  const startedAsWorker = ({ id }: { id: string }) =>
    mail.db.db
      .prepare('UPDATE dispatch_contexts SET process_incarnation = ? WHERE id = ?')
      .run(structuredWorkerProcessIncarnation(WORKER), id)
  /** A Dispatch that goes on with `of`, made by a turn for `startedFor`. */
  const follow = (startedFor: BotRequestAsker[] | undefined, of?: string) => {
    const run = mail.db.runs.createRun({
      objective: 'Ranger run',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: caller(RANGER_THREAD).orcaSessionId
    })
    const task = mail.db.tasks.createTask({ runId: run.id, spec: 'read the guide' })
    const id = `ctx_${task.id}`
    insertStartingDispatchContextRow(mail.db.db, {
      id,
      runId: run.id,
      taskId: task.id,
      contractVersion: 1,
      launchTokenHash: null,
      depth: 1,
      priorFailures: 0,
      followUpOfDispatchId: of,
      creatorStartedFor: startedFor
    })
    return mail.db.dispatches.getDispatchContextById(id)!
  }
  const stampOf = (dispatch: { acts_for: string | null }) =>
    dispatch.acts_for === null ? null : JSON.parse(dispatch.acts_for)
  const report = (dispatchId: string, from = `orca_session_id:${WORKER}`, named = true) =>
    mail.db.messages.insertMessage({
      from,
      to: `orca_session_id:${RANGER_THREAD}`,
      subject: 'done',
      type: 'worker_done',
      ...(named ? { payload: JSON.stringify({ dispatchId }) } : {}),
      runId: run.id
    }).id
  const whom = async (sessionId: string) =>
    whomBotTurnIsFor(mail.runtime, 'ranger', await runningTurnOf(mail.runtime, sessionId))
  const says = (sessionId: string) =>
    botTurnFor(mail.runtime, sessionId, { verifiedSessionId: sessionId })

  it.each<[string, BotRequestAsker[], Record<string, unknown>, unknown[]]>([
    ['the owner', [OWNER], typed, [OWNER]],
    ['the owner in an asker’s chat', [DANA], typed, [OWNER]],
    ['the owner in Slack, in an asker’s chat', [DANA], fromOwner, [ownerInSlack]],
    ['an asker in the owner’s chat', [OWNER], fromDana, [DANA]],
    ['an asker in their chat', [DANA], fromDana, [DANA]],
    ['another account', [OWNER], onAnotherAccount, [NOT_OWNER]],
    [
      'an unplaced one',
      [OWNER],
      { typedBy: { by: 'device', deviceId: 'd' } },
      [{ kind: 'unknown' }]
    ]
  ])('is for %s', async (_who, chat, opens, stamp) => {
    chatOf(RANGER_THREAD, ...chat)
    turns(RANGER_THREAD, opens)
    expect(stampOf(await start())).toMatchObject(stamp)
  })

  const digest: AutomationBotTarget = { botId: 'ranger', runsIn: 'new', resultsTo: 'chat' }
  it('keeps an automation for whoever had it made, with the helpers its runs start', async () => {
    chatOf(RANGER_THREAD, OWNER)
    for (const [opens, isFor] of [
      [typed, undefined],
      [fromOwner, undefined],
      [fromDana, { userId: 'U_DANA' }]
    ] as const) {
      turns(RANGER_THREAD, opens)
      const made = await withWhomItIsFor({ runtime: mail.runtime }, RANGER_THREAD, digest)
      expect(made.isFor).toEqual(isFor && expect.objectContaining(isFor))
      turns(RANGER_THREAD, typed, runOf(made))
      expect(await whom(RANGER_THREAD)).toMatchObject(isFor ?? OWNER)
      // What it posts is the owner's, as before.
      expect(await says(RANGER_THREAD)).toBe('owner')
      const started = await start()
      expect(stampOf(started)).toMatchObject([isFor ?? OWNER])
      // The helper's report, after the owner wrote last.
      const done = report(started.id)
      turns(RANGER_THREAD, runOf(made), typed, mailed(done))
      expect(await whom(RANGER_THREAD)).toMatchObject(isFor ?? OWNER)
      const { turn } = await readBotTurn(mail.runtime, mail.db, RANGER_THREAD)
      expect(whomBotTurnIsFor(mail.runtime, 'ranger', turn)).toMatchObject(isFor ?? OWNER)
      // What its run asks another bot for is theirs there too.
      chatOf(DOCS_CHAT, OWNER)
      turns(RANGER_THREAD, runOf(made))
      const { message: request } = await mail.sent(RANGER_THREAD, {
        to: 'bot:Docs',
        type: 'question',
        body: `Is the guide ready for ${isFor ? JSON.stringify(isFor) : JSON.stringify(opens)}?`
      })
      turns(DOCS_CHAT, { from: { ...mailed(request.id).from, sessionId: RANGER_THREAD } })
      const there = await readBotTurn(mail.runtime, mail.db, DOCS_CHAT)
      expect(whomBotTurnIsFor(mail.runtime, 'docs', there.turn)).toMatchObject(isFor ?? OWNER)
    }
    // Nobody's chat, and a teammate's own.
    expect(await withWhomItIsFor({ runtime: mail.runtime }, undefined, digest)).toEqual(digest)
    turns(RANGER_THREAD, fromDana)
    const theirs = { ...digest, home: 'acct-sol' }
    expect(await withWhomItIsFor({ runtime: mail.runtime }, RANGER_THREAD, theirs)).toEqual(theirs)
  })

  it('keeps an automation a helper outside the bot’s home makes for whom the helper works', async () => {
    // WORKER is in no bot's home: a chat, or a terminal, in a repo's worktree.
    const terminal = { terminalHandle: 'term-helper', paneKey: 'tab:leaf' }
    const agentRuns = vi.spyOn(mail.runtime.parts.agents, 'isTerminalRunningAgent')
    const inTerminal = { runtime: mail.runtime, orchestrationCompatibilityEvidence: terminal }
    chatOf(RANGER_THREAD, OWNER)
    for (const [opens, isFor] of [
      [typed, undefined],
      [fromDana, expect.objectContaining({ userId: 'U_DANA' })]
    ] as const) {
      turns(RANGER_THREAD, opens)
      const { id } = await start()
      const made = () => withWhomItIsFor({ runtime: mail.runtime }, WORKER, digest)
      expect((await made()).isFor).toEqual(isFor)
      // A chat started as a helper stays theirs once its task is over.
      startedAsWorker({ id })
      mail.db.db.prepare("UPDATE dispatch_contexts SET status = 'completed'").run()
      expect((await made()).isFor).toEqual(isFor)
      const old = { bot: digest, prompt: 'Old' }
      const edited = editedFor({ runtime: mail.runtime }, WORKER, old, { prompt: 'New' })
      await (isFor ? expect(edited).rejects.toThrow('Only the owner') : edited)

      expect((await withWhomItIsFor(inTerminal, undefined, digest)).isFor).toBeUndefined()
      mail.db.db
        .prepare(
          "UPDATE dispatch_contexts SET status = 'dispatched', assignee_handle = ?, assignee_pane_key = ? WHERE id = ?"
        )
        .run(terminal.terminalHandle, terminal.paneKey, id)
      expect((await withWhomItIsFor(inTerminal, undefined, digest)).isFor).toEqual(isFor)
      // Another computer's terminal of the same name is no helper here.
      const paired = { ...inTerminal, pairedDeviceId: 'd' }
      expect((await withWhomItIsFor(paired, undefined, digest)).isFor).toBeUndefined()
      // It too stays theirs once its task is over, while an agent still runs there.
      mail.db.db.prepare("UPDATE dispatch_contexts SET status = 'completed'").run()
      agentRuns.mockResolvedValue(true)
      expect((await withWhomItIsFor(inTerminal, undefined, digest)).isFor).toEqual(isFor)
      agentRuns.mockResolvedValue(false)
      expect((await withWhomItIsFor(inTerminal, undefined, digest)).isFor).toBeUndefined()
    }
    // The owner's words in a helper's chat are the owner's, and nobody else's are.
    const danas = { bot: { ...digest, isFor: DANA }, prompt: 'Old' }
    const rewrite = () => editedFor({ runtime: mail.runtime }, WORKER, danas, { prompt: 'New' })
    for (const [opens, owners] of [
      [typed, true],
      [{ typedBy: { by: 'device', deviceId: 'd', own: true } }, true],
      [{ typedBy: { by: 'device', deviceId: 'd' } }, false],
      [{ typedBy: { by: 'agent' } }, false]
    ] as const) {
      turns(WORKER, opens)
      const made = await withWhomItIsFor({ runtime: mail.runtime }, WORKER, digest)
      expect(made.isFor === undefined).toBe(owners)
      expect((await rewrite()).bot?.isFor?.kind).toBe(owners ? 'owner' : undefined)
    }
    // So are those of their own shell where a helper worked.
    const shell = { ...inTerminal, caller: { kind: 'local-cli' as const } }
    const inShell = () => editedFor(shell, undefined, danas, { prompt: 'New' })
    expect((await inShell()).bot?.isFor).toEqual(OWNER)
    agentRuns.mockResolvedValue(true)
    expect(await inShell()).toEqual({})
  })

  it('keeps a helper, and the turn it reports in, to the limits of whoever added to its task', async () => {
    chatOf(RANGER_THREAD, OWNER)
    for (const [opens, adds, others] of [
      [typed, fromDana, { relayed: true }],
      [fromDana, askedBy('U_ELI', 'Eli'), { relayed: true }],
      [fromDana, typed, {}]
    ] as const) {
      turns(RANGER_THREAD, opens)
      const { id } = await start()
      turns(RANGER_THREAD, adds)
      await mail.send(RANGER_THREAD, { to: `orca_session_id:${WORKER}`, subject: 'And the map' })
      turns(RANGER_THREAD, typed, mailed(report(id)))
      for (const chat of [WORKER, RANGER_THREAD]) {
        const made = await withWhomItIsFor({ runtime: mail.runtime }, chat, digest)
        expect(made.isFor).toMatchObject({ userId: 'U_DANA', ...others })
        const edit = editedFor({ runtime: mail.runtime }, chat, { bot: digest }, { prompt: 'New' })
        await expect(edit).rejects.toThrow('Only the owner')
      }
    }
  })

  it('leaves work a chat of no bot starts, and one Orca can’t read, on the safe side', async () => {
    sessionsOf.ranger = []
    expect(await startedWorkIsFor(mail.runtime, RANGER_THREAD)).toBeUndefined()
    sessionsOf.ranger = [RANGER_THREAD]
    chatOf(RANGER_THREAD, OWNER)
    turns(RANGER_THREAD, typed)
    const unreadable = vi.spyOn(mail.runtime.parts.orchestration, 'getOrchestrationDb')
    const fail = () => {
      throw new Error('unreadable')
    }
    unreadable.mockImplementationOnce(fail)
    expect(await startedWorkIsFor(mail.runtime, RANGER_THREAD)).toEqual([OWNER])
    unreadable.mockImplementation(fail)
    expect(await startedWorkIsFor(mail.runtime, RANGER_THREAD)).toEqual([NOT_OWNER])
  })

  it('keeps a worker in the bot’s home for them, also when another person goes on with it', async () => {
    sessionsOf.ranger!.push(WORKER)
    // Orca lists the worker's chat as the owner's.
    chatOf(WORKER, OWNER)
    chatOf(RANGER_THREAD, OWNER)
    for (const [opens, person, said] of [
      [typed, OWNER, 'owner'],
      [fromDana, { userId: 'U_DANA' }, 'someone_else'],
      [onAnotherAccount, NOT_OWNER, 'someone_else'],
      [typed, OWNER, 'owner']
    ] as const) {
      turns(RANGER_THREAD, opens)
      startedAsWorker(await start())
      turns(WORKER, { from: { sessionId: RANGER_THREAD } })
      expect(await whom(WORKER)).toMatchObject(person)
      expect(await says(WORKER)).toBe(said)
      // Its own worker is for them too.
      expect(await startedWorkIsFor(mail.runtime, WORKER)).toMatchObject([person])
    }
  })

  it('lets a teammate with full access and a device not compared keep what their own turn has', async () => {
    vi.spyOn(mail.runtime.parts.bots.records.shareRoles, 'accessOf').mockReturnValue('full')
    sessionsOf.ranger!.push(WORKER)
    chatOf(WORKER, DANA)
    chatOf(RANGER_THREAD, DANA)
    const rowan = { ...fromDana.asker, userId: 'U_ROWAN', viaAccount: 'acct-rowan' }
    const device = { typedBy: { by: 'device', deviceId: 'd' } }
    for (const [opens, person] of [
      [{ origin: 'connector', asker: rowan }, OWNER],
      [device, NOT_OWNER]
    ] as const) {
      turns(RANGER_THREAD, opens)
      expect(await whom(RANGER_THREAD)).toEqual(person)
      startedAsWorker(await start())
      turns(WORKER, { from: { sessionId: RANGER_THREAD } })
      expect(await whom(WORKER)).toEqual(person)
    }
  })

  it('gives a chat of the owner’s that is handed a task back to them after it', async () => {
    chatOf(RANGER_THREAD, OWNER)
    chatOf(DOCS_CHAT, OWNER)
    turns(RANGER_THREAD, fromDana)
    const { id, run_id: runId } = await start(RANGER_THREAD, DOCS_CHAT)
    const task = {
      from: {
        sessionId: RANGER_THREAD,
        orchestration: { message: 'task', runId, taskId: 't', dispatchId: id }
      }
    }
    turns(DOCS_CHAT, typed, task)
    expect(await whom(DOCS_CHAT)).toMatchObject({ userId: 'U_DANA' })
    // Mail about the task is the task's too.
    const notice = { ...mailed('msg_unknown').from.orchestration, dispatchId: id }
    turns(DOCS_CHAT, typed, { from: { sessionId: RANGER_THREAD, orchestration: notice } })
    expect(await whom(DOCS_CHAT)).toMatchObject({ userId: 'U_DANA' })
    for (const next of [
      typed,
      { origin: 'card-answer' },
      { typedBy: { by: 'device', deviceId: 'd', own: true } }
    ]) {
      turns(DOCS_CHAT, task, next)
      expect(await whom(DOCS_CHAT)).toEqual(OWNER)
      expect(await says(DOCS_CHAT)).toBe('owner')
    }
  })

  it('keeps a report’s person when no message is left before it, as after /clear', async () => {
    const continued = { origin: 'restart-continuation' }
    for (const [chat, asked, person, said] of [
      [DANA, typed, OWNER, 'owner'],
      [OWNER, fromDana, { userId: 'U_DANA' }, 'someone_else']
    ] as const) {
      mail.db.db.prepare('DELETE FROM bot_conversation_acts_for').run()
      chatOf(RANGER_THREAD, chat)
      turns(RANGER_THREAD, asked)
      const done = report((await start()).id)
      for (const after of [[], [continued], [continued, continued]]) {
        turns(RANGER_THREAD, mailed(done), ...after)
        expect(await whom(RANGER_THREAD)).toMatchObject(person)
        expect(await says(RANGER_THREAD)).toBe(said)
      }
    }
  })

  it('names an asker for a worker’s report only when they wrote what it works on', async () => {
    chatOf(RANGER_THREAD, DANA)
    const named = async (bot = 'ranger', chat = RANGER_THREAD) =>
      (await whomReadIsFor(mail.runtime, bot, chat, chat)).person
    const joined = async (opens: Record<string, unknown>) => {
      turns(RANGER_THREAD, opens)
      await mail.send(RANGER_THREAD, { to: `orca_session_id:${WORKER}`, subject: 'And the map' })
    }
    // The chat being theirs doesn't say who wrote this one.
    const unsaid = {}
    for (const [opens, joins, person] of [
      [fromDana, fromDana, { userId: 'U_DANA' }],
      [unsaid, fromDana, null],
      [fromDana, unsaid, null]
    ] as const) {
      turns(RANGER_THREAD, opens)
      const { id } = await start()
      await joined(joins)
      turns(RANGER_THREAD, fromDana, mailed(report(id)))
      expect((await named()) ?? null).toEqual(person && expect.objectContaining(person))
    }
    // What a worker of theirs asks another bot, they didn't write.
    chatOf(DOCS_CHAT, OWNER)
    turns(RANGER_THREAD, fromDana)
    await start()
    const { message: asked } = await mail.sent(WORKER, {
      to: 'bot:Docs',
      type: 'question',
      body: 'Is the guide ready?'
    })
    turns(DOCS_CHAT, mailed(asked.id))
    expect(await whom(DOCS_CHAT)).toMatchObject({ userId: 'U_DANA' })
    expect(await named('docs', DOCS_CHAT)).toBeUndefined()
  })

  it('adds an asker whose turn writes to a running worker, never the owner to an asker’s', async () => {
    const send = async (type?: string) =>
      mail.send(RANGER_THREAD, { to: `orca_session_id:${WORKER}`, subject: 'And the map', type })
    chatOf(RANGER_THREAD, OWNER)
    turns(RANGER_THREAD, typed)
    const { id } = await start()
    const stamp = () => stampOf(mail.db.dispatches.getDispatchContextById(id)!)
    await send()
    expect(stamp()).toEqual([OWNER])
    turns(RANGER_THREAD, fromDana)
    await send()
    await send()
    expect(stamp()).toMatchObject([OWNER, { userId: 'U_DANA' }])
    expect(mail.db.db.prepare('SELECT COUNT(*) AS n FROM messages').get()).toEqual({ n: 3 })
    turns(RANGER_THREAD, typed)
    await send()
    expect(stamp()).toMatchObject([OWNER, { userId: 'U_DANA' }])
    // Whoever may do what the owner may never joins an asker's.
    mail.db.db.prepare('UPDATE dispatch_contexts SET acts_for = ?').run(JSON.stringify([DANA]))
    await send()
    expect(stamp()).toEqual([DANA])
    // Nor does anyone join one that is over, or by a report.
    mail.db.db.prepare('UPDATE dispatch_contexts SET acts_for = NULL').run()
    turns(RANGER_THREAD, fromDana)
    await mail.send(RANGER_THREAD, {
      to: `dispatch:${id}`,
      type: 'escalation',
      payload: JSON.stringify({ dispatchId: id })
    })
    mail.db.db.prepare("UPDATE dispatch_contexts SET status = 'completed'").run()
    mail.db.dispatchBriefs.joinDispatchActsFor(id, [DANA])
    expect(mail.db.dispatches.getDispatchContextById(id)!.acts_for).toBeNull()
    mail.db.db.prepare("UPDATE dispatch_contexts SET status = 'dispatched'").run()
    await send()
    expect(stamp()).toMatchObject([OWNER, { userId: 'U_DANA' }])
    // Its report is then the asker's, until the owner goes on with it.
    turns(RANGER_THREAD, typed, mailed(report(id)))
    expect(await says(RANGER_THREAD)).toBe('someone_else')
  })

  it('reads the newest of a worker chat’s tasks', async () => {
    chatOf(RANGER_THREAD, OWNER)
    const started = []
    for (const opens of [typed, fromDana]) {
      turns(RANGER_THREAD, opens)
      started.push(await start())
    }
    started.forEach(startedAsWorker)
    expect(mail.db.dispatchBriefs.workerChatStamp(WORKER)).toBe(started[1]!.acts_for)
  })

  it('adds an asker who answers a running worker’s question or mails a group', async () => {
    chatOf(RANGER_THREAD, OWNER)
    for (const how of ['answers', 'replies', 'mails a group']) {
      turns(RANGER_THREAD, typed)
      const { id } = await start()
      const question = () =>
        mail.db.questions.createQuestion({
          runId: run.id,
          dispatchId: id,
          askerHandle: `orca_session_id:${WORKER}`,
          question: 'Which map?'
        }).message
      const asked =
        how === 'answers'
          ? question()
          : (
              await mail.sent(WORKER, {
                to: `run:${run.id}`,
                type: 'question',
                subject: 'Which map?'
              })
            ).message
      turns(RANGER_THREAD, fromDana)
      await (how === 'mails a group'
        ? mail.send(RANGER_THREAD, { to: '@all', subject: 'The old map' })
        : mail.reply(RANGER_THREAD, {
            id: asked.id,
            from: `orca_session_id:${RANGER_THREAD}`,
            run: run.id,
            body: 'The old one'
          }))
      expect(stampOf(mail.db.dispatches.getDispatchContextById(id)!)).toMatchObject([
        OWNER,
        { userId: 'U_DANA' }
      ])
    }
  })

  it.each(['is the first', 'repeats the first', 'is refused'] as const)(
    'counts an asker whose answer to a finished worker %s only when it reaches the worker',
    async (theirs) => {
      chatOf(RANGER_THREAD, OWNER)
      sessionsOf.ranger = [RANGER_THREAD, WORKER]
      turns(RANGER_THREAD, typed)
      const worker = await start()
      const { message: asked } = mail.db.questions.createQuestion({
        runId: run.id,
        dispatchId: worker.id,
        askerHandle: `orca_session_id:${WORKER}`,
        question: 'Which map?',
        to: `orca_session_id:${RANGER_THREAD}`,
        outsideRun: true
      })
      // Its chat has finished another task since; what it does now is for whom that one was.
      const later = await start()
      mail.db.db.prepare("UPDATE dispatch_contexts SET status = 'completed'").run()
      const answer = (body: string) =>
        mail.reply(RANGER_THREAD, {
          id: asked.id,
          from: `orca_session_id:${RANGER_THREAD}`,
          run: worker.run_id,
          body
        })
      if (theirs !== 'is the first') {
        await answer('The old one')
      }
      turns(RANGER_THREAD, fromDana)
      const reply = answer(theirs === 'is refused' ? 'The new one' : 'The old one')
      await (theirs === 'is refused'
        ? expect(reply).rejects.toMatchObject({ code: 'answer_conflict' })
        : reply)

      const counted = theirs === 'is the first' ? [OWNER, { userId: 'U_DANA' }] : [OWNER]
      expect(stampOf(mail.db.dispatches.getDispatchContextById(later.id)!)).toEqual(
        counted.map((person) => expect.objectContaining(person))
      )
      startedAsWorker(later)
      turns(WORKER, mailed(mail.db.questions.getQuestion(asked.id)!.answer_message_id!))
      expect(await says(WORKER)).toBe(theirs === 'is the first' ? 'someone_else' : 'owner')
    }
  )

  /** A question of the finished first task; its chat had another task since, and `next` goes on elsewhere. */
  const askedAfterReport = async (addressed: boolean) => {
    chatOf(RANGER_THREAD, OWNER)
    turns(RANGER_THREAD, typed)
    const first = await start()
    const { message: asked } = mail.db.questions.createQuestion({
      runId: run.id,
      dispatchId: first.id,
      askerHandle: `orca_session_id:${WORKER}`,
      question: 'Which map?',
      ...(addressed ? { to: `orca_session_id:${RANGER_THREAD}`, outsideRun: true } : {})
    })
    const later = await start()
    mail.db.db.prepare("UPDATE dispatch_contexts SET status = 'completed'").run()
    const next = follow([OWNER], first.id)
    turns(RANGER_THREAD, fromDana)
    return {
      later,
      answer: () =>
        mail.reply(RANGER_THREAD, {
          id: asked.id,
          from: `orca_session_id:${RANGER_THREAD}`,
          run: first.run_id,
          body: 'The old one'
        }),
      question: () => mail.db.questions.getQuestion(asked.id)!,
      stamps: () =>
        [later, next].map(({ id }) => stampOf(mail.db.dispatches.getDispatchContextById(id)!))
    }
  }
  const withDana = [OWNER, expect.objectContaining({ userId: 'U_DANA' })]

  it.each([
    ['in its chat, not where its older task goes on', true, false, [withDana, [OWNER]]],
    ['where its task goes on, not in its chat', false, false, [[OWNER], withDana]],
    ['in its chat, which still waits for it', true, true, [withDana, [OWNER]]]
  ])('counts an asker whose answer reaches a worker %s', async (_at, addressed, waits, stamps) => {
    const asked = await askedAfterReport(addressed)
    if (waits) {
      const { mail: mailPart } = mail.runtime.parts
      vi.spyOn(mailPart, 'hasMessageWaiterFor').mockImplementation((handle) =>
        handle.startsWith('question:')
      )
      vi.spyOn(mail.runtime, 'notifyMessageWaiters').mockReturnValue(true)
    }
    await asked.answer()
    expect(asked.stamps()).toEqual(stamps)
  })

  it.each(['coordinates a Run of its own', 'is at a later task'])(
    'counts an asker at a finished worker’s newest task when its chat %s',
    async (now) => {
      onTestFinished(() => void (addresses.chosenByOrca = false))
      const asked = await askedAfterReport(true)
      if (now === 'is at a later task') {
        mail.db.db
          .prepare("UPDATE dispatch_contexts SET status = 'dispatched' WHERE id = ?")
          .run(asked.later.id)
      } else {
        mail.db.runs.createRun({
          objective: 'Its own run',
          coordinatorHandle: null,
          coordinatorPaneKey: null,
          coordinatorOrcaSessionId: caller(WORKER).orcaSessionId
        })
      }
      addresses.chosenByOrca = true
      await asked.answer()
      const to = mail.db.inbox.getMessageById(asked.question().answer_message_id!)!.to_handle
      expect(to).toMatch(now === 'is at a later task' ? `dispatch:${asked.later.id}` : /^run:/)
      expect(asked.stamps()).toEqual([withDana, [OWNER]])
    }
  )

  it('keeps no answer whose asker could not be counted, so the same one again counts them', async () => {
    const asked = await askedAfterReport(true)
    vi.spyOn(mail.db.dispatchBriefs, 'joinDispatchActsFor').mockImplementationOnce(() => {
      throw new Error('disk full')
    })
    await expect(asked.answer()).rejects.toThrow('disk full')
    expect(asked.question().status).toBe('pending')
    await asked.answer()
    expect(asked.stamps()).toEqual([withDana, [OWNER]])
  })

  it('goes on with a finished worker for whom the turn is, the owner again too', () => {
    // A follow-up no turn says whom it is for keeps the narrower.
    for (const [next, stamp] of [
      [[OWNER], OWNER],
      [undefined, DANA]
    ] as const) {
      const danas = follow([DANA], follow([OWNER]).id)
      expect(stampOf(danas)).toEqual([DANA])
      expect(stampOf(follow(next && [...next], danas.id))).toEqual([stamp])
    }
  })

  it('wakes the chat for whom the worker was started, whoever wrote since', async () => {
    chatOf(RANGER_THREAD, DANA)
    const continued = { origin: 'restart-continuation' }
    for (const [asked, since, person, said] of [
      [typed, fromDana, OWNER, 'owner'],
      [fromDana, typed, { userId: 'U_DANA' }, 'someone_else']
    ] as const) {
      turns(RANGER_THREAD, asked)
      const { id } = await start()
      const done = report(id)
      for (const after of [[], [continued], [continued, continued]]) {
        turns(RANGER_THREAD, asked, since, mailed(done), ...after)
        expect(await whom(RANGER_THREAD)).toMatchObject(person)
        expect(await says(RANGER_THREAD)).toBe(said)
      }
    }
  })

  it('asks another bot for whom the worker was started, once its report wakes the chat', async () => {
    chatOf(RANGER_THREAD, OWNER)
    turns(RANGER_THREAD, fromDana)
    const done = report((await start()).id)
    turns(RANGER_THREAD, fromDana, typed, mailed(done))
    const { message: request } = await mail.sent(RANGER_THREAD, {
      to: 'bot:Docs',
      type: 'question',
      body: 'Is the guide ready?'
    })
    const record = botRequestRecord(mail.db, request.id)
    for (const people of [record?.askers, record?.askedBy, record?.isFor]) {
      expect(JSON.stringify(people)).toContain('U_DANA')
      expect(people).toHaveLength(1)
    }
  })

  it('keeps the owner’s record for a full-access teammate in the owner’s chat, theirs elsewhere', async () => {
    vi.spyOn(mail.runtime.parts.bots.records.shareRoles, 'accessOf').mockReturnValue('full')
    const rowan = { asker: { ...fromDana.asker, userId: 'U_ROWAN', viaAccount: 'acct-rowan' } }
    chatOf(RANGER_CHAT, DANA)
    chatOf(RANGER_THREAD, OWNER)
    for (const chat of [RANGER_THREAD, RANGER_CHAT]) {
      turns(chat, { origin: 'connector', ...rowan })
    }
    expect(stampOf(await start())).toMatchObject([{ ...OWNER, as: { userId: 'U_ROWAN' } }])
    // So they go on with an asker's worker as the owner does.
    const forOwner = await startedWorkIsFor(mail.runtime, RANGER_THREAD)
    expect(stampOf(follow(forOwner, follow([DANA]).id))).toEqual([OWNER])
    expect(stampOf(await start(RANGER_CHAT))).toMatchObject([{ userId: 'U_ROWAN' }])
  })

  it('counts everyone when a report’s worker is not known, or reports came for two people', async () => {
    chatOf(RANGER_THREAD, OWNER)
    turns(RANGER_THREAD, typed)
    const owners = report((await start()).id)
    turns(RANGER_THREAD, fromDana)
    const danas = report((await start()).id)
    turns(RANGER_THREAD, fromDana, mailed(owners, 'msg_unknown'))
    expect(await says(RANGER_THREAD)).toBe('someone_else')
    turns(RANGER_THREAD, typed, mailed(owners, danas))
    expect(await whom(RANGER_THREAD)).toMatchObject({ userId: 'U_DANA' })
    const { isFor } = await withWhomItIsFor({ runtime: mail.runtime }, RANGER_THREAD, digest)
    expect(isFor).toMatchObject({ userId: 'U_DANA', relayed: true })
    // Two reports in turn: the running turn is the newer one's.
    turns(RANGER_THREAD, typed, mailed(danas), mailed(owners))
    expect(await whom(RANGER_THREAD)).toEqual(OWNER)
  })

  it('takes a report only from the worker of the Dispatch it names', async () => {
    chatOf(RANGER_THREAD, OWNER)
    turns(RANGER_THREAD, typed)
    const { id } = await start()
    expect(workerMailIsFor(mail.db, report(id))).toEqual([OWNER])
    expect(workerMailIsFor(mail.db, report(id, undefined, false))).toEqual([OWNER])
    // Orca reports a worker's failed start or loss as its Dispatch.
    expect(workerMailIsFor(mail.db, report(id, `dispatch:${id}`, false))).toEqual([OWNER])
    expect(workerMailIsFor(mail.db, report(id, 'term_other'))).toBeNull()
    expect(workerMailIsFor(mail.db, report(id, 'term_other', false))).toBeNull()
  })

  it('keeps a worker’s mail for whom it worked when it sent it, once it is at another task', async () => {
    chatOf(RANGER_THREAD, OWNER)
    turns(RANGER_THREAD, fromDana)
    await start()
    const { message: asked } = await mail.sent(WORKER, {
      to: `run:${run.id}`,
      type: 'question',
      subject: 'Which map?'
    })
    turns(RANGER_THREAD, typed)
    await start()
    expect(workerMailIsFor(mail.db, asked.id)).toMatchObject([{ userId: 'U_DANA' }])
  })

  it('lets a chat an asker’s turn hands a task to write on its item', async () => {
    sessionsOf.ranger!.push(WORKER)
    chatOf(RANGER_THREAD, OWNER)
    const items = BotItemsStore.open(':memory:')
    vi.spyOn(mail.runtime.parts.bots.botItems, 'store').mockReturnValue(memoryBotItemsRemote(items))
    vi.spyOn(mail.runtime.parts.bots.botItems, 'chatRootOf').mockImplementation((id) => id)
    const comment = BOT_ITEMS_WRITE_METHODS.find(({ name }) => name === 'bots.items.comment')!
    try {
      // One item of the owner's and one of a teammate's, both in the chat that started the worker.
      for (const actsForAccounts of [null, ['acct-sol']]) {
        const { uid } = items.add(
          {
            ownerBotId: 'ranger',
            chatId: RANGER_THREAD,
            source: { kind: 'thread', title: null },
            actsForAccounts,
            title: 'Read the guide',
            status: 'working',
            links: []
          },
          { kind: 'bot', botId: 'ranger', chatId: RANGER_THREAD }
        )
        turns(RANGER_THREAD, fromDana)
        await start()
        await comment.handler(
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the comment method's own params, lost when it is found by name.
          { item: String(items.get(uid)!.number), text: 'Half way' } as never,
          context(WORKER)
        )
        expect(items.events(uid, 0, 50)).toContainEqual(
          expect.objectContaining({ kind: 'commented' })
        )
      }
    } finally {
      items.dispose()
    }
  })

  const askDocs = (from: string) =>
    mail.sent(from, { to: 'bot:Docs', type: 'question', body: 'Is the guide ready?' })

  it.each<[string, BotRequestAsker[], Record<string, unknown>[], object, object]>([
    ['the owner', [OWNER], [typed], OWNER, OWNER],
    ['the owner in an asker’s chat', [DANA], [typed], OWNER, OWNER],
    ['another account', [OWNER], [onAnotherAccount], NOT_OWNER, NOT_OWNER],
    ['a message without a sender', [OWNER], [{ origin: 'connector' }], NOT_OWNER, NOT_OWNER],
    [
      'the owner, who carries an asker’s earlier one',
      [OWNER],
      [{ ...fromOwner, carriedAskers: [fromDana.asker] }],
      { userId: 'U_DANA' },
      { userId: 'U_DANA' }
    ]
  ])('asks another bot for %s', async (_who, chat, asked, said, there) => {
    chatOf(RANGER_THREAD, ...chat)
    chatOf(DOCS_CHAT, OWNER)
    turns(RANGER_THREAD, ...asked)
    const { message: request } = await askDocs(RANGER_THREAD)
    expect(await whom(RANGER_THREAD)).toMatchObject(said)
    turns(DOCS_CHAT, { from: { ...mailed(request.id).from, sessionId: RANGER_THREAD } })
    expect(await whom(DOCS_CHAT)).toMatchObject(there)
  })

  it('asks another bot from a worker for whom the worker was started', async () => {
    chatOf(RANGER_THREAD, DANA)
    turns(RANGER_THREAD, typed)
    await start()
    turns(RANGER_THREAD, typed, fromDana)
    const { message: request } = await askDocs(WORKER)
    expect(botRequestRecord(mail.db, request.id)).toMatchObject({ askers: [OWNER], isFor: [OWNER] })
  })
})
