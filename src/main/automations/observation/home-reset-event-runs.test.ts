// An event still waiting in a bot's chat when that chat closes must run and answer once, and must never
// swallow later events of its subject. Real reset, automation service, store and chat host.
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
  hostTestOperationId
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { manualPickChat } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-usage-limit-manual-pick-chat.test-fixture'
import { reading } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-usage-limit-relaunched-chat.test-fixture'
import { appendRunningTurn } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-usage-limited-turn.test-fixture'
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
    await appendRunningTurn(rig.journal(), {
      fence: 1,
      name: 'work',
      userItemId: agentJournalSubmissionKey(work)
    })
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
  const chats = botChatSessions({
    bots: {
      list: () => [bot],
      setHome: async (_id, of, home) => (bot = { ...bot, ...withBotHome(bot, of, home) })
    },
    host: async () => rig.host,
    createChat: async (_bot, sessionId) => {
      if (!homeCanOpen) {
        throw new Error('start failed')
      }
      expect(
        await rig.host.attach(
          QUEUED_RIG_CALLER,
          hostTestAttachParams(null, {
            envelope: {
              sessionId,
              clientOperationId: hostTestOperationId(),
              expectedRuntimeFence: null,
              payloadFingerprint: ''
            },
            providerHandle: { kind: 'codex', threadId: `thread-${sessionId}` }
          })
        )
      ).toMatchObject({ ok: true })
      await show(sessionId)
    },
    showTab: async (_bot, sessionId) => {
      if (!homeCanOpen) {
        throw new Error('start failed')
      }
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
    const made = new AutomationService(store, {
      botDispatcher: dispatcher,
      terminalObserver: {
        resolveRunTerminal: (run) => run.chatSessionId,
        observeCompletion: async (sessionId, { signal, run }) =>
          watchAndDeliverBotRun({
            turns: await results.watch(),
            send: (await rebuildBotRunSend(
              rig.host,
              sessionId,
              automationRunOperationId(run!, 'run-message'),
              signal
            ))!,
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
    })
    onTestFinished(() => made.stop())
    return made
  }
  let service = newService()
  let events = 0
  const answered = new Set<string>()
  const answerPrompts = async () => {
    for (const [{ body, clientMessageId, sessionId }] of rig.dispatch.mock.calls) {
      if (body.origin !== 'automation-run' || answered.has(clientMessageId)) {
        continue
      }
      answered.add(clientMessageId)
      const { journal } = await rig.host.conversation(sessionId)
      const record = rig.store.getRecord(sessionId)!
      const fence = record.lease.runtimeFence
      const name = `answer-${answered.size}`
      const userItemId = agentJournalSubmissionKey(clientMessageId)
      const threadId = activeProviderContext(record).head!.handle.nativeId
      await appendRunningTurn(journal, { fence, name, userItemId })
      await rig.host.mutations.settleLateDispatch({
        sessionId,
        clientMessageId,
        providerIdentity: { provider: 'codex', threadId, turnId: name, ordinal: 0 }
      })
      const text = `${body.automationRun?.runId} in ${sessionId === OLD_HOME ? 'old' : 'new'} Home`
      const identity = { provider: 'orca', clientMessageId: name } as const
      await journal.appendItem(
        { provider: 'orca', clientMessageId: `${name}-text` },
        { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] },
        { fence, turnScope: { kind: 'turn', turnItemId: agentJournalItemKey(identity) } }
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
      const { clientDelivery } = rig.host.collaboratorsForTests()
      clientDelivery.publishJournal(sessionId, journal)
      await clientDelivery.drainStatusWrites()
    }
  }
  const statusOf = (id: string) =>
    store.listAutomationRuns(automation.id).find((run) => run.id === id)?.status

  return {
    rig,
    limited,
    chats,
    closeChat,
    show,
    answerPrompts,
    statusOf,
    failNextHome: () => (homeCanOpen = false),
    passTo: (offset: number) => limited!.pass(offset, reading(0, NOW + offset)),
    comment: async (): Promise<AutomationRun> => {
      events += 1
      const key = `comment-${events}`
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
  { case: 'closed on its own at a turn', waitsAt: 'turn', continueOn: false, action: 'close' },
  { case: 'tab hidden at a turn', waitsAt: 'turn', continueOn: false, action: 'hide' },
  {
    case: 'failed reset then restart at a turn',
    waitsAt: 'turn',
    continueOn: false,
    action: 'failed-reset'
  },
  { case: 'cleared at a limit', waitsAt: 'limit', continueOn: true, action: 'clear' },
  { case: 'restarted then rewound', waitsAt: 'limit', continueOn: true, action: 'restart-rewind' }
] as const)('an event $case swallows no later event', async ({ waitsAt, continueOn, action }) => {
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
  } else if (action === 'clear') {
    await eventually(async () => {
      const fields = { command: 'clear' as const }
      expect(
        await home.rig.host.conversationCommand(QUEUED_RIG_CALLER, {
          envelope: {
            ...home.rig.envelope(fields, 'agentSession.conversationCommand', hostTestOperationId()),
            expectedRuntimeFence: home.rig.store.getRecord(OLD_HOME)!.lease.runtimeFence
          },
          ...fields
        })
      ).toMatchObject({ ok: true })
    })
    const sent = []
    for (const minute of [1, 2, 3, 4]) {
      sent.push(...(await home.passTo(3_600_000 + minute * 60_000)))
    }
    expect(sent).toEqual([])
  } else {
    await home.restart()
    await home.show(OLD_HOME)
    const { journal } = await home.rig.host.conversation(OLD_HOME)
    const [person] = (await readTestJournalSnapshot(journal)).submissions
    const fields = {
      itemId: agentJournalSubmissionKey(person!.clientMessageId),
      expectedEpoch: journal.cursor().epoch
    }
    expect(
      await home.rig.host.mutations.rewind(QUEUED_RIG_CALLER, {
        envelope: {
          ...home.rig.envelope(fields, 'agentSession.rewind', hostTestOperationId()),
          expectedRuntimeFence: home.rig.store.getRecord(OLD_HOME)!.lease.runtimeFence
        },
        ...fields
      })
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
