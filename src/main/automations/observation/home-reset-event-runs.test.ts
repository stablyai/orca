// An event still waiting in a bot's chat when that chat closes must run and answer once, and must never
// swallow later events of its subject. Real reset, automation service, store and chat host.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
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
import { closeReplacedBotChat } from '../../bots/chats/bot-chat-replacement'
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
import {
  appendFailedTurn,
  appendRunningTurn
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-usage-limited-turn.test-fixture'
import { closeTestStores, testState } from '../../persistence/persistence-test-harness'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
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

/** A bot's Home whose first message waits at a usage limit, or behind a running turn. */
async function busyHome(waitsAt: 'limit' | 'turn', continueOn: boolean, rewinds?: true) {
  if (waitsAt === 'limit') {
    const limited = await manualPickChat({ continueOn, ...(rewinds && { rewinds, model: null }) })
    return { rig: limited.current, limited }
  }
  const rig = await createQueuedMessageTestRig({ restartable: true })
  onTestFinished(() => rig.dispose())
  await rig.store.setSessionTabVisibility(OLD_HOME, true)
  const work = await rig.workingSend()
  const userItemId = agentJournalSubmissionKey(work)
  await appendRunningTurn(rig.journal(), { fence: 1, name: 'work', userItemId })
  await rig.settleAccepted(work, 'work')
  return { rig, limited: null }
}

async function eventBot(waitsAt: 'limit' | 'turn', continueOn = false, rewinds?: true) {
  const { rig, limited } = await busyHome(waitsAt, continueOn, rewinds)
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
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: without a runtime the close only skips saved tab lists.
    closeReplacedBotChat(undefined as unknown as OrcaRuntimeService, id)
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
      const attached = await rig.host.attach(
        QUEUED_RIG_CALLER,
        hostTestAttachParams(null, {
          envelope: {
            sessionId,
            clientOperationId: hostTestOperationId(),
            expectedRuntimeFence: null,
            payloadFingerprint: ''
          },
          ...(bot.agent === 'claude'
            ? ({
                provider: 'claude',
                agent: 'claude',
                providerHandle: { kind: 'claude', sessionId, leafUuid: null },
                accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: '/private-fixture/claude' }
              } as const)
            : { providerHandle: { kind: 'codex', threadId: `thread-${sessionId}` } })
        })
      )
      expect(attached).toMatchObject({ ok: true })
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
  // A watch of a quit Orca reports nothing more.
  let life = 0
  results.watch = async (): Promise<BotTurnWatch> => {
    const { host } = rig
    const born = life
    const watch = watchBotTurnEnds(host, { waitForBackgroundWork: true, followsLimit: host })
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
        observeCompletion: async (sessionId, { signal, run }) => {
          if (!run) {
            throw new Error('no run to reattach')
          }
          const messageId = automationRunOperationId(run, 'run-message')
          const send = await rebuildBotRunSend(rig.host, sessionId, messageId, signal)
          return watchAndDeliverBotRun({
            turns: await results.watch(),
            send: send!,
            results,
            sessions: { release: async () => {} },
            automation,
            run,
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

  /** Answers each event prompt the agent has been given, naming the chat it ran in. */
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
      const thread = activeProviderContext(record).head!.handle.nativeId
      await appendRunningTurn(journal, { fence, name, userItemId })
      await rig.host.mutations.settleLateDispatch({
        sessionId,
        clientMessageId,
        providerIdentity:
          record.provider === 'claude'
            ? { provider: 'claude', sessionId: thread, uuid: name }
            : { provider: 'codex', threadId: thread, turnId: name, ordinal: 0 }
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

  const passTo = (offset: number) => limited!.pass(offset, reading(0, NOW + offset))

  return {
    chats,
    /** A person moves the chat to an account with room, which frees agent mail but no event. */
    pickAccountWithRoom: async () => {
      await limited!.pickB(1000)
      await passTo(1000)
      await passTo(20_000)
    },
    /** The limit's reset passes with nobody continuing, until `run` has its answer. */
    finishAfterReset: (run: AutomationRun) => {
      let offset = 2 * 3_600_000
      return eventually(async () => {
        await passTo((offset += 60_000))
        await answerPrompts()
        expect(statusOf(run.id)).toBe('completed')
      })
    },
    /** The next comment on the same pull request; returns the run that took it. */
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
      // A prompt sent at once launches only when its agent answers, which `finish` does.
      launched.catch(() => {})
      await eventually(() => expect(taken()).toBeDefined())
      if (events === 1) {
        await launched
      }
      return taken()!
    },
    crashTurn: () =>
      appendFailedTurn(
        rig.journal(),
        { fence: 1, name: 'work' },
        agentSessionFailureFact('providerExited')
      ),
    /** The person's /new in the same chat, once nothing runs there. */
    clearContext: () =>
      eventually(async () => {
        const fields = { command: 'clear' as const }
        const sent = rig.envelope(fields, 'agentSession.conversationCommand', hostTestOperationId())
        const expectedRuntimeFence = rig.store.getRecord(OLD_HOME)!.lease.runtimeFence
        expect(
          await rig.host.conversationCommand(QUEUED_RIG_CALLER, {
            envelope: { ...sent, expectedRuntimeFence },
            ...fields
          })
        ).toMatchObject({ ok: true })
      }),
    /** The person takes the chat back to before its first message, the one that hit the limit. */
    rewindToStart: async () => {
      const { journal } = await rig.host.conversation(OLD_HOME)
      const [person] = (await readTestJournalSnapshot(journal)).submissions
      const fields = {
        itemId: agentJournalSubmissionKey(person!.clientMessageId),
        expectedEpoch: journal.cursor().epoch
      }
      const envelope = {
        ...rig.envelope(fields, 'agentSession.rewind', hostTestOperationId()),
        expectedRuntimeFence: rig.store.getRecord(OLD_HOME)!.lease.runtimeFence
      }
      expect(
        await rig.host.mutations.rewind(QUEUED_RIG_CALLER, { envelope, ...fields })
      ).toMatchObject({ ok: true })
    },
    showHome: () => show(OLD_HOME),
    /** The limit's reset passes; returns the Continues Orca then sends by itself. */
    continuesAtReset: async () => {
      const sent = []
      for (const minute of [1, 2, 3, 4]) {
        sent.push(...(await passTo(3_600_000 + minute * 60_000)))
      }
      return sent
    },
    changeAgent: () => (bot = { ...bot, agent: 'claude' }),
    closeHome: () => closeChat(OLD_HOME),
    failNextHome: () => (homeCanOpen = false),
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
    /** Every result delivered so far, as its run and words. */
    delivered: () =>
      results.deliver.mock.calls.map(([{ run, ended }]) => [
        run.id,
        'outcome' in ended ? ended.message : ended.unavailable
      ])
  }
}

it.each([
  { waitsAt: 'limit', by: 'a new chat' },
  { waitsAt: 'turn', by: 'an agent change' }
] as const)(
  'an event waiting at a $waitsAt answers once from the new Home after $by',
  async ({ waitsAt, by }) => {
    const home = await eventBot(waitsAt)
    const first = await home.comment()
    if (by === 'an agent change') {
      home.changeAgent()
    }
    await home.chats.reset(savedBot.id, 'owner')
    await home.finish(first)
    const second = await home.comment()
    expect(second.id).not.toBe(first.id)
    await home.finish(second)
    expect(home.delivered()).toEqual([
      [first.id, `${first.id} in new Home`],
      [second.id, `${second.id} in new Home`]
    ])
  }
)

it.each([
  { waitsAt: 'limit', closed: 'on its own' },
  { waitsAt: 'turn', closed: 'by a reset that failed, then a restart' }
] as const)(
  'an event left at a $waitsAt in a chat closed $closed swallows no later event, and both answer once',
  async ({ waitsAt, closed }) => {
    const home = await eventBot(waitsAt)
    const first = await home.comment()
    if (closed === 'on its own') {
      expect(await home.closeHome()).toMatchObject({ stopped: true })
    } else {
      home.failNextHome()
      await expect(home.chats.reset(savedBot.id, 'owner')).rejects.toThrow('start failed')
      await home.restart()
    }
    const second = await home.comment()
    expect(second.id).not.toBe(first.id)
    await home.finish(second)
    await home.finish(first)
    expect(home.delivered()).toEqual([
      [second.id, `${second.id} in old Home`],
      [first.id, `${first.id} in old Home`]
    ])
  }
)

it.each([{ account: 'the limited account' }, { account: 'a hand-picked account with room' }])(
  'with automatic resume off, two events of one subject at a limit on $account each get a run and an answer',
  async ({ account }) => {
    const home = await eventBot('limit')
    const first = await home.comment()
    if (account !== 'the limited account') {
      await home.pickAccountWithRoom()
    }
    const second = await home.comment()
    expect(second.id).not.toBe(first.id)
    await home.finishAfterReset(second)
    expect(home.delivered()).toEqual([
      [first.id, `${first.id} in old Home`],
      [second.id, `${second.id} in old Home`]
    ])
  }
)

it.each([
  { held: 'at a limit with automatic resume on', waitsAt: 'limit', continueOn: true },
  { held: 'at a limit with automatic resume off', waitsAt: 'limit', continueOn: false },
  { held: 'behind a crashed turn', waitsAt: 'turn', continueOn: false }
] as const)(
  'an event waiting $held when the context is cleared swallows no later event, and both answer once',
  async ({ waitsAt, continueOn }) => {
    const home = await eventBot(waitsAt, continueOn)
    const first = await home.comment()
    if (waitsAt === 'turn') {
      await home.crashTurn()
    }
    await home.clearContext()
    if (waitsAt === 'limit') {
      // The clear withdrew the Continue, so the reset sends nothing: the next event frees the first.
      expect(await home.continuesAtReset()).toEqual([])
    }
    const second = await home.comment()
    expect(second.id).not.toBe(first.id)
    await home.finish(second)
    await home.finish(first)
    expect(home.delivered()).toEqual([
      [second.id, `${second.id} in old Home`],
      [first.id, `${first.id} in old Home`]
    ])
  }
)

it('an event waiting at a limit goes out by itself and answers once when the limited message is rewound', async () => {
  const home = await eventBot('limit', true, true)
  const first = await home.comment()
  await home.rewindToStart()
  await home.finish(first)
  expect(home.delivered()).toEqual([[first.id, `${first.id} in old Home`]])
})

it.each([{ resume: 'on' }, { resume: 'off' }])(
  'an event held by a restart after a rewind swallows no later event, and both answer once (automatic resume $resume)',
  async ({ resume }) => {
    const home = await eventBot('limit', resume === 'on', true)
    const first = await home.comment()
    await home.restart()
    await home.showHome()
    await home.rewindToStart()
    const second = await home.comment()
    expect(second.id).not.toBe(first.id)
    await home.finish(second)
    await home.finish(first)
    expect(home.delivered()).toEqual([
      [second.id, `${second.id} in old Home`],
      [first.id, `${first.id} in old Home`]
    ])
  }
)
