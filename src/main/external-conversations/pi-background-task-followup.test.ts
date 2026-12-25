import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionSendBodyFingerprint } from '../../shared/agent-session/requests/structured-agent-session-send-mutation'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import { makeTestBot } from '../bots/bot.test-fixture'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import { JsonlRpcTimelineLane } from '../jsonl-rpc/timeline-lane'
import {
  openStopJournal,
  target
} from '../native-chat/agent-session-journal/journal-stop-writer.test-fixture'
import { applyJournalDomainSubmission } from '../native-chat/agent-session-journal/journal-domain-submission-admission'
import { applyJournalDomainDispatch } from '../native-chat/agent-session-journal/journal-domain-dispatch'
import { readJournalSqlPoint } from '../native-chat/agent-session-journal/journal-sql-point-read'
import { journalSqlReads } from '../native-chat/agent-session-journal/journal-sql-reads'
import {
  enqueueFilledJournalConnectorReply,
  fillJournalConnectorReplies,
  sentJournalConnectorReplies
} from '../native-chat/agent-session-journal/connector-replies/journal-connector-replies'
import {
  readJournalConnectorReplies,
  readOwedJournalConnectorReplies
} from '../native-chat/agent-session-journal/connector-replies/journal-connector-replies-read'
import { PiRpcTurns } from '../pi/rpc/rpc-turns'
import { PiRpcJoinedTurns } from '../pi/rpc/rpc-joined-turns'
import { TelegramBotApiClient } from '../telegram/telegram-bot-api'
import { FakeTelegramServer } from '../telegram/__tests__/fake-telegram-server'
import { TelegramStateStore } from '../telegram/telegram-state-store'
import { telegramReplyAccount } from '../telegram/telegram-addressing'
import { drainTelegramOutboxForBot, TelegramAnswerProgress } from '../telegram/telegram-reply-drain'
import { chatPaneKey, type ConversationChat } from './external-conversation-chat'
import { endedTurn } from './external-conversation-ended-turn'
import { conversationReplyFill } from './external-conversation-reply-fill'
import { handleUnwatchedLocalTurnEnd, LocalTurnReplyQueue } from './local-turn-reply-queue'
import { queueLocalReply } from './local-connector-replies'
import type { ExternalConversationLinkStore } from './external-conversation-links'

const BOT_ID = '100001001'
const TOKEN = `${BOT_ID}:TEST_ONLY_${'a'.repeat(20)}`
const conversation = {
  source: 'telegram' as const,
  externalId: `telegram:${BOT_ID}:-500001:topic:7`
}
const paneKey = chatPaneKey(target.sessionId)
const account = telegramReplyAccount(BOT_ID)
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(1_700_000_000_000)
})
afterEach(() => vi.useRealTimers())

it.each([
  'origin',
  'unknown',
  'mixed-unknown',
  'mixed',
  'reused-id',
  'mismatched-id',
  'replay',
  'local',
  'steer-before-launch',
  'steer-after-launch',
  'joined-send',
  'extra-user',
  'subagent_steer',
  'subagent_reply',
  'subagent_resume',
  'subagent_workflow',
  'subagent_inspector',
  'subagent_child_command',
  'codemode',
  'slash-command',
  'stopped-steer',
  'wake-steer',
  'unstamped',
  'late',
  'old-order',
  'missing-details',
  'unlinked',
  'other-thread',
  'explicit',
  'restart'
])('only reports an idle Pi completion to its original group (%s)', async (scenario) => {
  const fixture = openStopJournal({ transitions: true })
  const { db } = fixture
  const dir = mkdtempSync(join(tmpdir(), 'pi-telegram-followup-'))
  const fake = new FakeTelegramServer()
  let replaying = scenario === 'replay'
  const journal: ConnectorReplyJournal = {
    read: async () => readJournalConnectorReplies(db),
    readOwed: async (acct, after, limit) => readOwedJournalConnectorReplies(db, acct, after, limit),
    fillOutcomes: async (fills) => fillJournalConnectorReplies(db, fills, Date.now()) > 0,
    sent: async (keys) => sentJournalConnectorReplies(db, keys, Date.now()),
    enqueueFilled: async (row) => enqueueFilledJournalConnectorReply(db, row)
  }
  const queue = new LocalTurnReplyQueue({ journal: () => journal })
  let link: ExternalConversationLink | undefined = {
    ...conversation,
    paneKey,
    sessionId: target.sessionId,
    agent: 'pi',
    bot: { kind: 'bot', botId: 'test-bot' },
    createdAt: Date.now() - 1000
  }
  const store: ExternalConversationLinkStore = {
    getWorktreeMeta: () => undefined,
    setWorktreeMeta: () => {},
    getRepos: () => [],
    getAllWorktreeMeta: () => ({}),
    getFolderWorkspaces: () => [{ id: 'workspace', externalConversations: link ? [link] : [] }]
  }
  const reads = journalSqlReads(
    { point: async (req) => readJournalSqlPoint(db, req) },
    target.sessionId
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: endedTurn only calls journalReads.
  const chat = { journalReads: async () => reads } as unknown as ConversationChat
  function createTurns(generation: string) {
    const lane = new JsonlRpcTimelineLane({
      sink: { tryAppendTransition: fixture.sink.tryAppendTransition! },
      sessionId: target.sessionId,
      agent: 'pi',
      generation,
      namespace: target.sessionId,
      pauseReading: () => {},
      resumeReading: () => {},
      onFailed: (reason) => {
        throw new Error(reason)
      },
      onInputAccepted: (id) => {
        db.exec('BEGIN IMMEDIATE')
        applyJournalDomainDispatch(
          db,
          target,
          { kind: 'dispatch', input: { ...joined.accepted(id), clientMessageId: id, fence: 1 } },
          Date.now()
        )
        db.exec('COMMIT')
      }
    })
    const turns = new PiRpcTurns({
      lane,
      generation,
      replaying: () => replaying,
      send: async () => {},
      request: async () => ({
        sessionFile: '/synthetic/pi.jsonl',
        isStreaming: false,
        isCompacting: false
      }),
      accepting: (id, opener) => joined.accepting(id, opener),
      settled: () => {},
      idle: () => {},
      showsIdleRow: () => false,
      failed: (error) => {
        throw error
      }
    })
    const joined = new PiRpcJoinedTurns(turns, lane)
    return { turns, lane }
  }
  let { turns, lane } = createTurns('first')
  const admit = async (
    id: string,
    body: AgentJournalMessageItem,
    message = 'Start background work'
  ) => {
    db.exec('BEGIN IMMEDIATE')
    applyJournalDomainSubmission(
      db,
      dir,
      target,
      {
        kind: 'submission',
        input: {
          clientMessageId: id,
          body,
          payloadFingerprint: agentSessionSendBodyFingerprint(target.sessionId, body),
          fence: 1,
          handoverRecorded: true,
          origin: 'client',
          source: { kind: 'user' }
        }
      },
      {
        identity: {
          sessionId: target.sessionId,
          workspaceId: 'workspace',
          hostId: 'local',
          agent: 'pi',
          providerHandle: null
        }
      },
      Date.now()
    )
    db.exec('COMMIT')
    await turns.submit(id, Date.now(), { type: 'prompt', message })
  }
  const messageEvent = (message: Record<string, unknown>) => {
    turns.receive({ type: 'message_start', message })
    turns.receive({ type: 'message_end', message })
  }
  const start = () => {
    vi.setSystemTime(Date.now() + 1000)
    turns.receive({ type: 'agent_start' })
    turns.receive({
      type: 'response',
      command: 'prompt',
      success: true,
      data: { disposition: 'started' }
    })
    messageEvent({ role: 'user', content: 'Start work' })
  }
  const steer = async (body: AgentJournalMessageItem, echoUser = true) => {
    await admit('steer', body)
    turns.receive({
      type: 'response',
      command: 'prompt',
      success: true,
      data: { disposition: echoUser ? 'queued' : 'handled' }
    })
    if (echoUser) {
      messageEvent({ role: 'user', content: 'Private steer' })
    }
  }
  const launch = (id: string) => {
    turns.receive({ type: 'tool_execution_start', toolName: 'subagent', toolCallId: id })
    turns.receive({
      type: 'tool_execution_end',
      toolName: 'subagent',
      toolCallId: id,
      result: {
        content: [],
        details: { runId: id, asyncId: scenario === 'mismatched-id' ? 'other' : id }
      }
    })
  }
  async function finish(text: string) {
    const turnId = lane.openTurnId!
    const message = {
      role: 'assistant',
      content: [{ type: 'text', text }],
      stopReason: 'stop',
      timestamp: Date.now()
    }
    messageEvent(message)
    turns.receive({ type: 'agent_settled' })
    await tick()
    expect(turns.working).toBe(false)
    const cursor = {
      epoch: target.epoch,
      sequence: Number(
        db.prepare('SELECT last_sequence FROM journal_chat_state').get()?.last_sequence
      )
    }
    return {
      turnId,
      readTurn: () => endedTurn(chat, target.sessionId, turnId, cursor),
      at: Date.now()
    }
  }
  try {
    await fake.start()
    fake.registerBot(TOKEN, { id: Number(BOT_ID), is_bot: true, first_name: 'Test' })
    const client = new TelegramBotApiClient({ token: TOKEN, apiBaseUrl: fake.baseUrl })
    const stateStore = new TelegramStateStore(join(dir, 'state.json'))
    const progress = new TelegramAnswerProgress()
    const drain = () =>
      drainTelegramOutboxForBot({
        journal,
        telegramBotId: BOT_ID,
        client,
        stateStore,
        getBot: () => makeTestBot({ id: 'test-bot', name: 'Test' }),
        finishSlot: async () => undefined,
        progress,
        now: Date.now
      })
    const posts = () =>
      fake.recordedCalls
        .filter((c) => c.method === 'sendMessage')
        .map((c) => ({
          chat: c.body.chat_id,
          topic: c.body.message_thread_id,
          text: String(c.body.text)
        }))
    const localBody: AgentJournalMessageItem = {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: 'Start work' }]
    }
    await admit('inbound', {
      ...localBody,
      origin: 'connector',
      ...(scenario === 'unstamped'
        ? {}
        : { connectorDelivery: { account, conversation, deliveryId: 'inbound-test' } })
    })
    start()
    if (scenario === 'steer-before-launch') {
      await steer(localBody)
    }
    launch('run-a')
    if (scenario === 'extra-user') {
      messageEvent({ role: 'user', content: 'Extra input' })
    }
    if (scenario === 'steer-after-launch' || scenario === 'joined-send') {
      await steer(localBody, scenario !== 'joined-send')
    }
    const first = await finish('Working on it.')
    const read = await first.readTurn()
    if (scenario === 'joined-send') {
      expect(read.turnHasLocalSteer).toBe(true)
    }
    if (scenario !== 'unstamped') {
      expect(read.stamps).toHaveLength(1)
      await conversationReplyFill(
        () => journal,
        () => {}
      )({
        sessionId: target.sessionId,
        turnItemId: read.turnItemId!,
        stamps: read.stamps!,
        outcome: 'success',
        prose: read.turnBotProse!,
        bot: true,
        links: []
      })
      expect(await drain()).toBe(true)
      expect(posts()).toHaveLength(1)
    } else {
      link = { ...link!, bot: undefined }
    }
    replaying = false
    if (scenario === 'slash-command') {
      await admit('other', localBody, '/subagents-steer run-a private input')
      turns.receive({
        type: 'response',
        command: 'prompt',
        success: true,
        data: { disposition: 'handled' }
      })
      await tick()
    } else if (
      scenario.startsWith('subagent_') ||
      ['mixed', 'reused-id', 'codemode', 'stopped-steer'].includes(scenario)
    ) {
      await admit('other', localBody)
      start()
      if (scenario === 'mixed' || scenario === 'reused-id') {
        launch(scenario === 'mixed' ? 'run-b' : 'run-a')
      } else {
        if (scenario === 'stopped-steer') {
          turns.stop()
        }
        turns.receive({
          type: 'tool_execution_start',
          toolName: scenario === 'stopped-steer' ? 'subagent_steer' : scenario,
          toolCallId: 'modify-a'
        })
      }
      await finish('Local work started.')
    }
    if (scenario === 'restart') {
      turns.end()
      lane.dispose()
      ;({ turns, lane } = createTurns('second'))
    }
    const runIds =
      scenario === 'mixed'
        ? ['run-a', 'run-b']
        : scenario === 'mixed-unknown'
          ? ['run-a', 'unknown']
          : [scenario === 'unknown' ? 'unknown' : 'run-a']
    const message = {
      role: 'custom',
      customType: 'subagent-notify',
      display: true,
      content: 'Finished',
      details:
        scenario === 'missing-details' ? undefined : { runs: runIds.map((runId) => ({ runId })) }
    }
    if (scenario === 'old-order') {
      messageEvent(message)
    }
    if (scenario === 'local') {
      await admit('local', localBody)
      start()
    } else {
      vi.setSystemTime(Date.now() + 1000)
      turns.receive({ type: 'agent_start' })
    }
    turns.receive({ type: 'turn_start' })
    if (scenario === 'late') {
      messageEvent({ role: 'custom', customType: 'other-extension', content: 'Private wake' })
    }
    if (scenario !== 'old-order') {
      messageEvent(message)
    }
    if (scenario === 'wake-steer') {
      await steer(localBody)
    }
    if (scenario === 'unlinked') {
      link = undefined
    } else if (scenario === 'other-thread') {
      link = { ...link!, externalId: `telegram:${BOT_ID}:-500002:topic:8` }
    }
    if (scenario === 'explicit') {
      await queueLocalReply(journal, {
        paneKey,
        key: conversation,
        replyId: 'explicit',
        text: 'Explicit answer.',
        turnId: Date.now()
      })
      // connectorPostAttempts captures the real clock at module load; bracket it with fixed bounds.
      vi.setSystemTime(4_000_000_000_000)
    }
    const second = await finish('Background work complete.')
    const secondRead = await second.readTurn()
    expect(secondRead.turnBotProse).toBe('Background work complete.')
    expect(secondRead.originOpener?.body).toEqual(
      ['origin', 'unlinked', 'other-thread', 'explicit'].includes(scenario)
        ? expect.objectContaining({
            connectorDelivery: { account, conversation, deliveryId: 'inbound-test' }
          })
        : undefined
    )
    const handleEnd = () =>
      handleUnwatchedLocalTurnEnd({
        store,
        news: { kind: 'turn-ended', sessionId: target.sessionId, outcome: 'success', ...second },
        origin: 'local',
        signal: new AbortController().signal,
        enqueueLocalTurnReply: (event) => queue.enqueue(event)
      })
    for (let duplicate = 0; duplicate < 2; duplicate++) {
      handleEnd()
      await tick()
      await queue.flush()
      expect(await drain()).toBe(true)
    }
    expect(posts()).toEqual([
      ...(scenario === 'unstamped'
        ? []
        : [{ chat: -500001, topic: 7, text: expect.stringContaining('Working on it.') }]),
      ...(scenario === 'origin'
        ? [{ chat: -500001, topic: 7, text: expect.stringContaining('Background work complete.') }]
        : scenario === 'explicit'
          ? [{ chat: -500001, topic: 7, text: expect.stringContaining('Explicit answer.') }]
          : [])
    ])
  } finally {
    turns.end()
    lane.dispose()
    queue.dispose()
    await fake.close()
    fixture.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
