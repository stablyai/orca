import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { activeProviderContext } from '#shared/agent-session/conversation-context/agent-session-provider-context'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '#shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import { runHasEvent } from '#shared/automation-event-triggers'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import type { Bot } from '#shared/bot-types'
import { withBotHome } from '#shared/bots/chats/bot-home-of'
import { botChatSessions } from '../../bots/chats/bot-chat-session'
import type { BotTurnWatch } from '../../bots/runs/bot-run-turn-watch'
import { watchBotTurnEnds } from '../../bots/runs/bot-run-turn-watch'
import { readTestJournalSnapshot } from '../../native-chat/agent-session-journal/chat-reads/journal-observation.test-support'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as OLD_HOME,
  hostTestAttachParams,
  hostTestMessage,
  hostTestOperationId
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  mailNotice,
  manualPickChat
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-usage-limit-manual-pick-chat.test-fixture'
import { reading } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-usage-limit-relaunched-chat.test-fixture'
import {
  appendRunningTurn,
  appendUsageLimitedTurn
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-usage-limited-turn.test-fixture'
import { withTestAgentSessionDatabase } from '../../runtime/agent-session/records/agent-session-record-store-persistence.test-fixture'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { closeTestStores, testState } from '../../persistence/persistence-test-harness'
import { closeStructuredAgentSessionChild } from '../../runtime/agent-session/lifecycle/structured-agent-session-close'
import {
  agentIdentityDispatcher,
  bot as savedBot,
  storeWith
} from '../automation-launch.test-fixture'
import { AutomationService } from '../automation-service'
import { watchAndDeliverBotRun } from '../bot-run-watch-delivery'
import { automationRunOperationId } from '../launch/automation-run-operation'
import { rebuildBotRunSend } from './runtime-bot-run-observer'
import { sendRunPromptKeptAtRestart } from './self-sent-run-restart-recovery'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (plaintext: string) => Buffer.from(`encrypted:${plaintext}`, 'utf-8'),
    decryptString: (ciphertext: Buffer) => ciphertext.toString('utf-8').slice('encrypted:'.length)
  }
}))
beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-home-reset-events-'))
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
})
afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await closeTestStores()
  vi.useRealTimers()
  vi.restoreAllMocks()
  rmSync(testState.dir, { recursive: true, force: true })
})
async function eventBot(waitsAt: 'limit' | 'turn', continueOn = false, rewinds?: true) {
  let limited: Awaited<ReturnType<typeof manualPickChat>> | null = null
  let rig: Awaited<ReturnType<typeof createQueuedMessageTestRig>>
  if (waitsAt === 'limit') {
    limited = await manualPickChat({ continueOn, ...(rewinds && { rewinds, model: null }) })
    rig = limited.current
  } else {
    rig = await createQueuedMessageTestRig({ restartable: true })
    onTestFinished(() => rig.dispose())
    await rig.store.setSessionTabVisibility(OLD_HOME, true)
    const work = await rig.workingSend()
    const userItemId = agentJournalSubmissionKey(work)
    await appendRunningTurn(rig.journal(), { fence: 1, name: 'work', userItemId })
    await rig.settleAccepted(work, 'work')
  }
  setStructuredAgentSessionHost(rig.host)
  let bot: Bot = { ...savedBot, agent: 'codex', chatSessionId: OLD_HOME }
  const { store, automation } = await storeWith({
    prompt: 'Review it',
    on: [{ id: 'on-comment', source: 'github', event: 'comment' }],
    bot: { botId: bot.id, runsIn: 'chat', resultsTo: 'none' }
  })
  let homeCanOpen = true
  const show = (id: string) => rig.host.tabs.setSessionTabVisibility(id, true)
  const closeChat = (id: string) =>
    closeStructuredAgentSessionChild(id, { evictedBy: 'bot-chat-replaced', skipBotHandover: true })
  const guardOpen = () => {
    if (!homeCanOpen) {
      throw new Error('start failed')
    }
  }
  const chats = botChatSessions({
    bots: {
      list: () => [bot],
      setHome: async (_id, of, home) => (bot = { ...bot, ...withBotHome(bot, of, home) })
    },
    host: async () => rig.host,
    createChat: async (_bot, sessionId) => {
      guardOpen()
      const envelope = {
        sessionId,
        clientOperationId: hostTestOperationId(),
        expectedRuntimeFence: null,
        payloadFingerprint: ''
      }
      const providerHandle = { kind: 'codex' as const, threadId: `thread-${sessionId}` }
      const params = hostTestAttachParams(null, { envelope, providerHandle })
      expect(await rig.host.attach(QUEUED_RIG_CALLER, params)).toMatchObject({ ok: true })
      await show(sessionId)
    },
    showTab: async (_bot, sessionId) => {
      guardOpen()
      await show(sessionId)
    },
    closeChat,
    moveRunChat: (...args) => service.moveRunChat(...args),
    dropUnreadMail: async () => {}
  })
  const { dispatcher, results } = agentIdentityDispatcher(chats)
  let life = 0
  results.watch = async (): Promise<BotTurnWatch> => {
    const born = life
    const watch = watchBotTurnEnds(rig.host, {
      waitForBackgroundWork: true,
      followsLimit: rig.host
    })
    return {
      dispose: () => watch.dispose(),
      next: (send) =>
        new Promise((resolve, reject) => {
          void watch.next(send).then(
            (end) => born === life && resolve(end),
            (error: unknown) => born === life && reject(error)
          )
        })
    }
  }
  const newService = () => {
    const runtime = new OrcaRuntimeService()
    vi.spyOn(runtime.parts.chatHost, 'ensureStructuredAgentSessionHost').mockResolvedValue()
    const made = new AutomationService(store, {
      botDispatcher: dispatcher,
      terminalObserver: {
        resolveRunTerminal: (run) => run.chatSessionId,
        observeCompletion: async (sessionId, { signal, run }) => {
          await sendRunPromptKeptAtRestart(runtime, run!, signal)
          const opId = automationRunOperationId(run!, 'run-message')
          const send = (await rebuildBotRunSend(rig.host, sessionId, opId, signal))!
          return watchAndDeliverBotRun({
            turns: await results.watch(),
            send,
            results,
            sessions: { release: async () => {} },
            automation,
            run: run!,
            bot,
            runsIn: 'chat',
            resultsTo: 'none',
            ownsConversation: false,
            signal
          })
        }
      }
    })
    onTestFinished(() => made.stop())
    return made
  }
  let service = newService()
  let events = 0
  const answered = new Set<string>()
  const finishTurn = async (
    sessionId: string,
    clientMessageId: string,
    name: string,
    result: string | { resetsAt: number }
  ) => {
    const { journal } = await rig.host.conversation(sessionId)
    const record = rig.store.getRecord(sessionId)!
    const fence = record.lease.runtimeFence
    const userItemId = agentJournalSubmissionKey(clientMessageId)
    const threadId = activeProviderContext(record).head!.handle.nativeId
    await appendRunningTurn(journal, { fence, name, userItemId })
    const providerIdentity = { provider: 'codex' as const, threadId, turnId: name, ordinal: 0 }
    await rig.host.mutations.settleLateDispatch({ sessionId, clientMessageId, providerIdentity })
    if (typeof result === 'string') {
      const identity = { provider: 'orca', clientMessageId: name } as const
      const turnItemId = agentJournalItemKey(identity)
      await journal.appendItem(
        { provider: 'orca', clientMessageId: `${name}-text` },
        { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: result }] },
        { fence, turnScope: { kind: 'turn', turnItemId } }
      )
      await journal.appendItem(
        identity,
        {
          kind: 'turn',
          turnId: name,
          providerTurnId: name,
          state: 'completed',
          outcome: 'success',
          startedAt: NOW,
          completedAt: NOW,
          userItemId
        },
        { fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
    } else {
      await appendUsageLimitedTurn(journal, { fence, name, userItemId, resetsAt: result.resetsAt })
    }
    const { clientDelivery } = rig.host.collaboratorsForTests()
    clientDelivery.publishJournal(sessionId, journal)
    await clientDelivery.drainStatusWrites()
  }
  const answerPrompts = async () => {
    for (const [{ body, clientMessageId, sessionId }] of rig.dispatch.mock.calls) {
      const auto = body.origin === 'automation-run' || body.from?.kind === 'agent'
      if (!auto || answered.has(clientMessageId)) {
        continue
      }
      answered.add(clientMessageId)
      const text = `${body.automationRun?.runId ?? 'mail'} in ${sessionId === OLD_HOME ? 'old' : 'new'} Home`
      await finishTurn(sessionId, clientMessageId, `answer-${answered.size}`, text)
    }
  }
  const statusOf = (id: string) =>
    store.listAutomationRuns(automation.id).find((run) => run.id === id)?.status
  const oldJournal = () => rig.host.conversation(OLD_HOME).then((c) => c.journal)
  const oldEnvelope = (method: string, fields: Record<string, unknown>) => ({
    ...rig.envelope(fields, method, hostTestOperationId()),
    expectedRuntimeFence: rig.store.getRecord(OLD_HOME)!.lease.runtimeFence
  })
  const clearChat = async () => {
    const fields = { command: 'clear' as const }
    const envelope = oldEnvelope('agentSession.conversationCommand', fields)
    expect(
      await rig.host.conversationCommand(QUEUED_RIG_CALLER, { envelope, ...fields })
    ).toMatchObject({ ok: true })
  }
  return {
    rig,
    limited,
    chats,
    closeChat,
    show,
    oldJournal,
    oldEnvelope,
    clearChat,
    finishTurn,
    answerPrompts,
    statusOf,
    deliveries: () => results.deliver.mock.calls,
    failNextHome: () => (homeCanOpen = false),
    passTo: (offset: number, used = 0, reset?: number) =>
      limited!.pass(offset, reading(used, NOW + offset, reset)),
    comment: async (): Promise<AutomationRun> => {
      const key = `comment-${++events}`
      const taken = () =>
        store.listAutomationRuns(automation.id).find((run) => runHasEvent(run, key))
      const launched = service.runForEvent(automation.id, {
        triggerId: 'on-comment',
        source: 'github',
        event: 'comment',
        key,
        subject: 'PR#42',
        occurredAt: Date.now()
      })
      launched.catch(() => {})
      await eventually(() => expect(taken()).toBeDefined())
      if (events === 1) {
        await launched
      }
      return taken()!
    },
    restart: async () => {
      life += 1
      service.stop()
      await rig.crashRestartHostFromDisk()
      setStructuredAgentSessionHost(rig.host)
      service = newService()
      service.start()
    },
    finish: (run: AutomationRun) =>
      eventually(async () => {
        await answerPrompts()
        expect(statusOf(run.id)).toBe('completed')
      }),
    delivered: () =>
      results.deliver.mock.calls.map(([{ run, ended }]) => [
        run.id,
        'outcome' in ended ? ended.message : ended.unavailable
      ])
  }
}

it('an event waiting at a limit answers once from the new Home after a reset', async () => {
  const home = await eventBot('limit')
  const first = await home.comment()
  await home.chats.reset(savedBot.id, 'owner')
  await home.finish(first)
  const second = await home.comment()
  expect(second.id).not.toBe(first.id)
  await home.finish(second)
  expect(home.delivered()).toEqual([
    [first.id, `${first.id} in new Home`],
    [second.id, `${second.id} in new Home`]
  ])
})
it.each(['the limited account', 'a hand-picked account with room'] as const)(
  'with automatic resume off, two events of one subject at a limit on %s each get a run and an answer',
  async (account) => {
    const home = await eventBot('limit')
    const first = await home.comment()
    if (account !== 'the limited account') {
      await home.limited!.pickB(1000)
      await home.passTo(1000)
      await home.passTo(20_000)
    }
    const second = await home.comment()
    expect(second.id).not.toBe(first.id)
    let offset = 2 * 3_600_000
    await eventually(async () => {
      await home.passTo((offset += 60_000))
      await home.answerPrompts()
      expect(home.statusOf(second.id)).toBe('completed')
    })
    expect(home.delivered()).toEqual([
      [first.id, `${first.id} in old Home`],
      [second.id, `${second.id} in old Home`]
    ])
  }
)

it.each([
  ['closed on its own at a turn', 'turn', false, 'close'],
  ['tab hidden at a turn', 'turn', false, 'hide'],
  ['failed reset then restart at a turn', 'turn', false, 'failed-reset'],
  ['restarted then rewound', 'limit', true, 'restart-rewind'],
  ['cleared by an older version', 'limit', true, 'old-clear']
] as const)('an event %s swallows no later event', async (_case, waitsAt, continueOn, action) => {
  const home = await eventBot(waitsAt, continueOn, action === 'restart-rewind' ? true : undefined)
  const first = await home.comment()
  if (action === 'close') {
    expect(await home.closeChat(OLD_HOME)).toMatchObject({ stopped: true })
  } else if (action === 'hide') {
    await home.rig.host.tabs.setSessionTabVisibility(OLD_HOME, false)
  } else if (action === 'failed-reset') {
    home.failNextHome()
    await expect(home.chats.reset(savedBot.id, 'owner')).rejects.toThrow('start failed')
    await home.restart()
  } else if (action === 'old-clear') {
    const id = automationRunOperationId(first, 'run-message')
    const sql = `UPDATE journal_queue_cards SET payload_json=json_set(payload_json,'$.unattended',json(?)) WHERE session_id=? AND message_id=?`
    const flip = (v: string) =>
      withTestAgentSessionDatabase(home.rig.root, (db) => db.prepare(sql).run(v, OLD_HOME, id))
    await flip('false')
    await home.clearChat()
    await flip('true')
  } else {
    await home.restart()
    await home.show(OLD_HOME)
    const journal = await home.oldJournal()
    const [person] = (await readTestJournalSnapshot(journal)).submissions
    const fields = {
      itemId: agentJournalSubmissionKey(person!.clientMessageId),
      expectedEpoch: journal.cursor().epoch
    }
    const envelope = home.oldEnvelope('agentSession.rewind', fields)
    expect(
      await home.rig.host.mutations.rewind(QUEUED_RIG_CALLER, { envelope, ...fields })
    ).toMatchObject({ ok: true })
  }
  const second = await home.comment()
  expect(second.id).not.toBe(first.id)
  if (action === 'hide') {
    return
  }
  await home.finish(second)
  await home.finish(first)
  expect(home.delivered()).toEqual([
    [second.id, `${second.id} in old Home`],
    [first.id, `${first.id} in old Home`]
  ])
})

it.each([
  ['fresh chat', false, false, true],
  ['quit before the clear', 'before', false, true],
  ['quit before the first claim', 'saved', false, true],
  ['restart right after clear', 'after', false, true],
  ['still limited, auto-continue on', false, true, true],
  ['still limited, auto-continue off', false, true, false],
  ['restart after reset with auto-continue off', 'reset', true, false]
] as const)(
  'clearing while an event waits at a limit (%s)',
  async (_case, restart, stillLimited, continueOn) => {
    const home = await eventBot('limit', continueOn)
    const first = await home.comment()
    let second: AutomationRun | undefined
    let draftId: string | undefined
    const cardState = async (id: string) =>
      (await (await home.oldJournal()).queuedMessages.get(id))?.state
    if (restart === 'before' || restart === 'saved' || restart === 'reset') {
      if (restart !== 'reset') {
        await home.limited!.queueAgent('agent mail', mailNotice())
      }
      second = await home.comment()
      draftId = hostTestOperationId()
      const { queuedMessages } = await home.oldJournal()
      await queuedMessages.insert({
        messageId: draftId,
        body: hostTestMessage('typed'),
        unattended: false,
        deliveryMode: 'queue'
      })
      if (restart === 'before') {
        await home.limited!.rest()
        await home.restart()
        await home.show(OLD_HOME)
      }
    }
    const third = restart === 'reset' ? await home.comment() : undefined
    if (restart === 'saved') {
      home.rig.host.queued.drain.dispose()
    }
    const cardId = automationRunOperationId(first, 'run-message')
    const before = home.rig.dispatch.mock.calls.length
    const releaseStart = restart === 'after' ? home.rig.holdNextStart() : null
    await home.clearChat()
    const clearSeq = (await (await home.rig.host.journalReads(OLD_HOME)).contextFloor())!.sequence
    if (releaseStart) {
      await eventually(async () => expect(await cardState(cardId)).toBe('dispatched'))
    }
    if (restart === 'after' || restart === 'saved') {
      await home.restart()
      releaseStart?.()
      await home.show(OLD_HOME)
    }
    const dispatches = () => home.rig.dispatch.mock.calls.slice(before)
    const eventCalls = () => dispatches().filter(([c]) => c.body.origin === 'automation-run')
    await eventually(() => expect(eventCalls()).toHaveLength(1))
    const sentId = eventCalls()[0]![0].clientMessageId
    const sentSub = await (await home.rig.host.journalReads(OLD_HOME)).submission(sentId)
    expect(sentSub!.submittedSequence!).toBeGreaterThan(clearSeq)
    if (!stillLimited) {
      await home.finish(second ?? first)
      expect(dispatches().map(([c]) => c.body.automationRun?.runId ?? 'mail')).toEqual(
        second ? [first.id, 'mail', second.id] : [first.id]
      )
      expect(home.delivered()).toEqual([
        [first.id, `${first.id} in old Home`],
        ...(second ? [[second.id, `${second.id} in old Home`]] : [])
      ])
      if (draftId) {
        expect(await cardState(draftId)).toBe('waiting')
      }
      for (const minute of [1, 2, 3, 4]) {
        expect(await home.passTo(3_600_000 + minute * 60_000)).toEqual([])
      }
      expect(dispatches()).toHaveLength(second ? 3 : 1)
      return
    }
    const reset = NOW + 7_200_000
    await home.finishTurn(OLD_HOME, sentId, 'fresh-limit', { resetsAt: reset })
    if (!continueOn) {
      await eventually(() => expect(home.deliveries()).toHaveLength(1))
      expect(home.deliveries()[0]![0]).toMatchObject({
        run: { id: first.id },
        ended: { outcome: 'failure' }
      })
    }
    expect(await home.passTo(3_660_000, third ? 100 : 0, third ? reset : undefined)).toEqual([])
    if (!continueOn && !third) {
      return
    }
    if (continueOn) {
      expect(home.statusOf(first.id)).toBe('dispatched')
    }
    let offset = reset - NOW
    await eventually(async () => {
      await home.passTo((offset += 60_000), 0, third ? reset : undefined)
      const child = home.rig.host.collaboratorsForTests().sessions.get(OLD_HOME)?.child
      if (child?.phase === 'starting') {
        home.rig.proveOpen()
      }
      expect(dispatches()).toHaveLength(2)
    })
    if (third) {
      home.rig.host.queued.drain.dispose()
      await home.finish(second!)
      await home.restart()
      await home.show(OLD_HOME)
      await home.finish(third)
      const runIds = eventCalls().map(([c]) => c.body.automationRun?.runId)
      expect(runIds).toEqual([first.id, second!.id, third.id])
      expect(await cardState(draftId!)).toBe('waiting')
      return
    }
    const contId = dispatches().at(-1)![0].clientMessageId
    const contSub = await (await home.rig.host.journalReads(OLD_HOME)).submission(contId)
    expect(contSub?.continuesTurnItemId).toBe(
      agentJournalItemKey({ provider: 'orca', clientMessageId: 'fresh-limit' })
    )
    await home.finishTurn(OLD_HOME, contId, 'fresh-ok', `${first.id} after fresh limit`)
    await eventually(() => expect(home.statusOf(first.id)).toBe('completed'))
    expect(home.delivered()).toEqual([[first.id, `${first.id} after fresh limit`]])
  }
)
