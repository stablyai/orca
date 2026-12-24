// A turn's end settles only the messages that turn answered; one still queued keeps what it shows.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import type { AgentStatusIpcPayload } from '../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import type { AgentPaneChange } from '../agent-hooks/observations/agent-transition-detector'
import { makeTestBot } from '../bots/bot.test-fixture'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import { chatPaneKey, type ChatNews } from '../external-conversations/external-conversation-chat'
import type { EndedChatTurn } from '../external-conversations/external-conversation-ended-turn'
import {
  ConversationEvents,
  type ConversationEventsDeps
} from '../external-conversations/external-conversation-events'
import { restartCutTurnEnds } from '../external-conversations/external-conversation-restart-cuts'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { FakeTelegramServer } from './__tests__/fake-telegram-server'
import { TelegramBotApiClient } from './telegram-bot-api'
import { TelegramBridge } from './telegram-bridge'
import { telegramReplyAccount } from './telegram-bridge-delivery'
import { TelegramStateStore } from './telegram-state-store'

const BOT_ID = '100001001'
const TOKEN = `${BOT_ID}:TEST_ONLY_scout_${'a'.repeat(20)}`
const DM = `telegram:${BOT_ID}:500001:dm`
const NOW = 1_700_000_100_000
const paneKey = chatPaneKey('chat-1')
const conversation = { source: 'telegram' as const, externalId: DM }
const deliveryOf = (id: number) => `tg:${BOT_ID}:500001:${id}`

const message = (itemId: string, fields: Partial<AgentJournalMessageItem>) => ({
  itemId,
  revision: 0,
  sequence: 1,
  observedAt: 1,
  body: { kind: 'message' as const, role: 'user' as const, blocks: [], ...fields }
})
const stamp = (id: number) => ({
  account: telegramReplyAccount(BOT_ID),
  conversation,
  deliveryId: deliveryOf(id)
})
const ask = (id: number) =>
  message(`ask-${id}`, { origin: 'connector', connectorDelivery: stamp(id) })
// Mail from a worker this conversation's earlier turn started: it wakes the chat, no one asked now.
const report = message('report', {
  from: {
    kind: 'agent',
    orchestration: { message: 'mail-notice', mailbox: 'run:1', dispatchId: null, messages: [] },
    senders: [
      {
        party: { address: 'worker:1', terminalHandle: null, orcaSessionId: null },
        name: 'Worker',
        relation: 'worker',
        toConversation: true
      }
    ]
  }
})

let close: (() => Promise<void>)[] = []
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true })
})
afterEach(async () => {
  for (const run of close.splice(0).toReversed()) {
    await run()
  }
  close = []
  vi.useRealTimers()
})

async function world() {
  const fake = new FakeTelegramServer()
  const apiBaseUrl = await fake.start()
  fake.registerBot(TOKEN, {
    id: Number(BOT_ID),
    is_bot: true,
    first_name: 'Scout',
    username: 'scout_bot'
  })
  const dir = mkdtempSync(join(tmpdir(), 'telegram-queued-'))
  close.push(
    async () => rmSync(dir, { recursive: true, force: true }),
    () => fake.close()
  )
  const link: ExternalConversationLink = {
    ...conversation,
    sessionId: 'chat-1',
    agent: 'claude',
    paneKey,
    bot: { kind: 'bot', botId: 'bot-scout' },
    createdAt: 0
  }
  const folder = { id: 'folder-1', externalConversations: [link] }
  const row = {
    paneKey,
    state: 'working',
    prompt: '',
    connectionId: null,
    receivedAt: 1_000,
    stateStartedAt: 1_000,
    structuredHost: 'owned'
  } satisfies AgentStatusIpcPayload
  let running: ReturnType<typeof message> | null = null
  let change: (change: AgentPaneChange) => void = () => {}
  let news: (news: ChatNews) => void = () => {}
  const owed: JournalConnectorReplyRow[] = []
  const journal: ConnectorReplyJournal = {
    read: async () => [...owed],
    readOwed: async () => [...owed],
    fillOutcomes: async () => false,
    sent: async (keys) => {
      const gone = new Set(keys.map((key) => key.deliveryId))
      owed.splice(0, owed.length, ...owed.filter((each) => !gone.has(each.deliveryId)))
    }
  }
  const deps = {
    store: {
      getRepos: () => [],
      getWorktreeMeta: () => undefined,
      setWorktreeMeta: () => {},
      getAllWorktreeMeta: () => ({}),
      getFolderWorkspaces: () => [folder],
      getFolderWorkspace: () => folder,
      updateFolderWorkspace: () => {}
    },
    readHookRow: () => row,
    onAgentPaneChange: (listener: typeof change) => {
      change = listener
      return () => {}
    },
    onChatNews: (listener: typeof news) => {
      news = listener
      return () => {}
    },
    pendingPrompt: () => null,
    pendingPrompts: () => [],
    promptStanding: () => 'unknown',
    chatTurnOrigin: () => (running === report ? 'local' : 'delivery'),
    chatTurnDelivered: () => running !== null && running !== report,
    chatTurnDelivery: () => undefined,
    chatTurnWaiting: () => false,
    runningTurnReported: () => running === report,
    workLinks: async () => [],
    workerActivities: async () => null,
    promptsAudience: () => true,
    turnOpener: () => running,
    asyncQuestionOpener: () => null,
    openAsyncQuestionId: () => null,
    setTimer: () => ({ cancel: () => {} }),
    now: () => 2_000
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stubs of what a told turn reads
  const events = new ConversationEvents(deps as unknown as ConversationEventsDeps)
  const seam = {
    receipts: { known: () => false },
    watch: (_host: unknown, listener: Parameters<ConversationEvents['watch']>[0]) =>
      events.watch(listener),
    linkedChat: () => ({ sessionId: 'chat-1', worktreeId: 'folder:folder-1' }),
    send: async () => ({ outcome: 'accepted' as const })
  }
  const client = new TelegramBotApiClient({ token: TOKEN, apiBaseUrl })
  const bot = makeTestBot({ id: 'bot-scout', name: 'Scout', folderWorkspaceId: 'folder-1' })
  const clock = { now: NOW }
  const bridge = new TelegramBridge({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow seam double
    seam: () => seam as unknown as ExternalConversationSeam,
    host: () => ({}),
    stateStore: new TelegramStateStore(join(dir, 'state.json')),
    getClient: (id) => (id === BOT_ID ? client : null),
    listConnectedBotIds: () => [BOT_ID],
    getBotForTelegramId: () => bot,
    replyJournal: () => journal,
    now: () => clock.now
  })
  bridge.startWatching()
  close.push(async () => bridge.stopWatching())
  const calls = (method: string) => fake.recordedCalls.filter((call) => call.method === method)
  const deletedIds = () => calls('deleteMessage').map((call) => call.body.message_id)
  return {
    bridge,
    clock,
    events,
    owed,
    link,
    typing: () => calls('sendChatAction').length,
    deletedIds,
    /** Messages whose 👀 was taken off, in order. */
    cleared: () =>
      calls('setMessageReaction')
        .filter((call) => Array.isArray(call.body.reaction) && call.body.reaction.length === 0)
        .map((call) => call.body.message_id),
    posted: () =>
      calls('sendMessage')
        .map((call) => String(call.body.text))
        .filter((text) => text !== 'Working on it…'),
    say: (id: number) =>
      bridge.dispatchInbound({
        kind: 'message',
        bot,
        botRef: { telegramBotId: BOT_ID, botUsername: 'scout_bot', botId: 'bot-scout' },
        target: { telegramBotId: BOT_ID, chatId: 500001, kind: 'dm' },
        externalId: DM,
        isNewThread: false,
        text: `message ${id}`,
        senderId: '500001',
        senderName: 'Maya',
        role: 'owner',
        isDm: true,
        context: [],
        message: {
          message_id: id,
          date: NOW / 1000,
          chat: { id: 500001, type: 'private' },
          from: { id: 500001, is_bot: false, first_name: 'Maya' }
        }
      }),
    start: (opener: ReturnType<typeof message>, at: number) => {
      running = opener
      row.stateStartedAt = at
      row.state = 'working'
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the pane is read
      change({ paneKey } as AgentPaneChange)
    },
    end: (turn: EndedChatTurn, outcome: 'success' | 'failure' = 'success') => {
      news({
        kind: 'turn-ended',
        sessionId: 'chat-1',
        outcome,
        readTurn: async () => turn,
        at: 3_000
      })
      running = null
    },
    // The fake server answers over a real socket, so this waits in real time.
    settled: () => sleep(80),
    owe: (id: number, prose: string) =>
      owed.push({
        ...stamp(id),
        sessionId: 'chat-1',
        epoch: 'e',
        messageId: `m-${id}`,
        queued: false,
        fill: { answerDeliveryId: deliveryOf(id), outcome: 'answered', prose, filledAt: NOW }
      })
  }
}

it('keeps the 👀, working message and typing of a message queued behind a worker report turn', async () => {
  const w = await world()
  w.start(report, 1_500)
  await w.say(40)
  w.end({ opener: report, stamps: [] })
  await w.settled()
  expect(w.cleared()).toEqual([])
  expect(w.deletedIds()).toEqual([])

  // Its own turn runs and answers it: only now does everything it showed go.
  w.start(ask(40), 1_600)
  const typed = w.typing()
  w.clock.now += 15 * 60_000
  await vi.advanceTimersByTimeAsync(10_000)
  await vi.waitFor(() => expect(w.typing()).toBeGreaterThan(typed))
  w.owe(40, 'The answer.')
  w.end({ opener: ask(40), stamps: [stamp(40)] })
  await vi.waitFor(() => {
    expect(w.posted()).toEqual(['The answer.'])
    expect(w.cleared()).toEqual([40])
    expect(w.deletedIds()).toHaveLength(1)
  })
  await w.settled()
  const stopped = w.typing()
  await vi.advanceTimersByTimeAsync(10_000)
  await w.settled()
  expect(w.typing()).toBe(stopped)
})

it('settles an answered message at its turn end though a message behind it still waits', async () => {
  const w = await world()
  await w.say(40)
  w.start(ask(40), 1_500)
  await w.say(41)
  w.end({ opener: ask(40), stamps: [stamp(40)] }, 'failure')
  await vi.waitFor(() => expect(w.cleared()).toContain(40))
  await w.settled()
  expect(w.cleared()).toEqual([40])
  expect(w.deletedIds()).toEqual([])
})

it('leaves a waiting message alone when a late answer to an earlier one is posted', async () => {
  const w = await world()
  await w.say(41)
  w.owe(40, 'Late answer to the earlier message.')
  await w.bridge.drainReplies(BOT_ID)
  await w.settled()
  expect(w.posted()).toEqual(['Late answer to the earlier message.'])
  expect(w.cleared()).toEqual([])
  expect(w.deletedIds()).toEqual([])
})

it('leaves a message sent after a restart alone when the turn the restart cut ends', async () => {
  const w = await world()
  await w.say(41)
  const [cut] = await restartCutTurnEnds({
    cutByLastRun: new Set(['chat-1']),
    linksFor: () => [
      { link: w.link, workspace: { worktreeId: 'folder:folder-1', sshHostId: null } }
    ],
    open: async () => undefined,
    offeredCuts: async () => new Map(),
    cutOf: async () => ({ turnId: 'turn-1', cause: 'quit' }),
    openerOf: async () => ask(40),
    startedAt: NOW - 1_000,
    now: () => NOW
  })
  expect(cut).toBeDefined()
  w.events.tell(cut!)
  await w.settled()
  expect(w.cleared()).toEqual([])
  expect(w.deletedIds()).toEqual([])
})

it('drops a waiting message that no turn takes, ten minutes after the turn before it ended', async () => {
  const w = await world()
  await w.say(40)
  w.start(report, 1_500)
  w.clock.now += 15 * 60_000
  w.end({ opener: report, stamps: [] })
  await w.settled()
  await vi.advanceTimersByTimeAsync(5_000)
  await w.settled()
  expect(w.deletedIds()).toEqual([])
  w.clock.now += 10 * 60_000
  await vi.advanceTimersByTimeAsync(5_000)
  await vi.waitFor(() => expect(w.deletedIds()).toHaveLength(1))
})
