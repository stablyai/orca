import { createCodexJournalTranslator } from '../codex/structured/journal/codex-structured-journal-translation'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it, vi } from 'vitest'
import { agentSessionFailureFact } from '../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../shared/agent-session/failures/agent-session-failure-words'
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import { JournalSqlBatchError } from '../native-chat/agent-session-journal/journal-sql-batch'
import {
  journalSqlFailure,
  restoreJournalSqlFailure
} from '../native-chat/agent-session-journal/journal-sql-failure'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_THREAD as THREAD,
  HOST_TEST_SESSION as SESSION,
  hostTestOperationId
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import { ChatDeliveries, type LinkableChat } from './external-conversation-chat-delivery'
import {
  watchChatNews,
  type ConversationChat,
  type ConversationChatHost
} from './external-conversation-chat'

// The real chat host and journal: a connector message whose start failed, then the conversation's next.
const KEY = { source: 'slack' as const, externalId: 'T1:C1:1.2:UBOT' }
const CHAT: LinkableChat = {
  worktreeId: 'home',
  sessionId: SESSION,
  agent: 'codex',
  bot: { kind: 'bot', botId: 'bot-1' }
}
// Later than any send here: 2100-01-01.
const AFTER_EVERY_SEND = 4_102_444_800_000
let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  await rig?.dispose()
  rig = undefined
})

/** The host as the seam reads it; `send` may act first, as a person racing the delivery would. */
function chatHost(
  host: StructuredAgentSessionHost,
  before?: (attempt: number) => Promise<void>
): ConversationChatHost {
  const view: StructuredAgentSessionHost = Object.create(host)
  let attempt = 0
  view.send = async (...args) => {
    attempt += 1
    await before?.(attempt)
    return host.send(...args)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the real host is what runtimeChatHost hands the seam.
  const chat = view as unknown as ConversationChat
  return { current: () => chat, ensure: async () => chat, onChanged: () => () => {} }
}

async function journal() {
  return (await rig!.host.conversation(SESSION)).journal
}

/** A delivery its agent's launch refused as signed out: a returned card. */
async function failedStart(deliveries: ChatDeliveries, text: string): Promise<string> {
  const sent = await deliveries.deliver(chatHost(rig!.host), KEY, CHAT, {
    text,
    deliveryId: `d-${text}`,
    signal: new AbortController().signal
  })
  expect(sent).toEqual({ outcome: 'accepted' })
  const j = await journal()
  const [{ clientMessageId: id }] = await j.reads.sendFingerprints()
  // Its agent is still starting, and the launch then reports it isn't signed in.
  expect((await j.reads.submission(id))?.handedOverAt).toBeUndefined()
  await j.settleStartFailure({
    startKey: id,
    clientMessageId: id,
    fence: rig!.store.getRecord(SESSION)!.lease.runtimeFence,
    ...agentSessionFailureWords(agentSessionFailureFact('notSignedIn'), { surface: 'rejection' })
  })
  expect((await j.queuedMessages.returned()).map(({ card }) => card.messageId)).toEqual([id])
  // Its failed start ended its turn.
  deliveries.origin(SESSION, null)
  return id
}

async function lastSent(): Promise<{ id: string; body: AgentJournalMessageItem }> {
  const j = await journal()
  const id = (await j.reads.sendFingerprints()).at(-1)!.clientMessageId
  const body = (await j.reads.historySourceItems([id]))[0]?.body
  if (body?.kind !== 'message') {
    throw new Error(`no message ${id}`)
  }
  return { id, body }
}

it('keeps the next delivery when a local turn ends with a send owed', async () => {
  rig = await createQueuedMessageTestRig()
  const local = await rig.workingSend()
  const chats = chatHost(rig.host)
  const deliveries = new ChatDeliveries(() => {})
  const ends: string[] = []
  const stop = watchChatNews(chats, (news) => {
    if (news.kind === 'turn-ended') {
      ends.push(deliveries.origin(SESSION, null, news.owedMessageIds))
    }
  })
  const sink = rig.providerEvents()
  const translator = createCodexJournalTranslator({
    sink,
    sessionId: SESSION,
    primaryThreadId: () => THREAD,
    now: () => NOW
  })
  const turn = (done: boolean) =>
    translator.handle({
      type: 'notification',
      sessionId: SESSION,
      threadId: THREAD,
      method: done ? 'turn/completed' : 'turn/started',
      params: {
        threadId: THREAD,
        turn: { id: 'turn-local', status: done ? 'completed' : 'inProgress' }
      },
      observedAt: NOW
    })
  try {
    await rig.settleAccepted(local, 'local')
    turn(false)
    await sink.written!()
    await deliveries.deliver(chats, KEY, CHAT, {
      text: 'follow up',
      deliveryId: 'next',
      signal: new AbortController().signal
    })
    turn(true)
    await sink.written!()
    await expect.poll(() => ends).toEqual(['local'])
    expect(deliveries.started(SESSION, AFTER_EVERY_SEND)).toBe('next')
  } finally {
    stop()
    translator.dispose()
  }
})

it('carries the failed message into the next one through send admission, once', async () => {
  rig = await createQueuedMessageTestRig({ starting: true })
  const deliveries = new ChatDeliveries(vi.fn())
  const root = await failedStart(deliveries, 'root')

  expect(
    await deliveries.deliver(chatHost(rig.host), KEY, CHAT, {
      text: 'next',
      deliveryId: 'd-next',
      signal: new AbortController().signal
    })
  ).toEqual({ outcome: 'accepted' })
  const next = await lastSent()
  expect(next.body.blocks.map((block) => (block.type === 'text' ? block.text : block))).toEqual([
    expect.stringMatching(/^\[Orca: sent .*\]\nroot$/),
    'next'
  ])
  expect(await (await journal()).queuedMessages.get(root)).toMatchObject({
    state: 'dispatched',
    consumedAs: next.id
  })
  expect(await (await journal()).queuedMessages.returned()).toEqual([])
})

it('a Retry racing the send leaves the delivery its own turn, not the Retry’s', async () => {
  rig = await createQueuedMessageTestRig({ starting: true })
  const deliveries = new ChatDeliveries(vi.fn())
  const root = await failedStart(deliveries, 'root')
  let retryTurn: string | undefined = 'unread'
  const chats = chatHost(rig.host, async (attempt) => {
    if (attempt === 1) {
      // The owner presses Retry on the card after the send read it.
      expect(await rig!.sendNow(root)).toMatchObject({ ok: true })
    } else {
      // The Retry's turn starts before the message is sent again (any time after the first attempt).
      retryTurn = deliveries.started(SESSION, AFTER_EVERY_SEND)
    }
  })

  expect(
    await deliveries.deliver(chats, KEY, CHAT, {
      text: 'next',
      deliveryId: 'd-next',
      signal: new AbortController().signal
    })
  ).toEqual({ outcome: 'accepted' })
  expect(retryTurn).toBeUndefined()
  // Sent alone: the card went with the Retry.
  expect((await lastSent()).body.carriedCards).toBeUndefined()
})

it('an abort after a refused attempt is refused, never read as sent', async () => {
  rig = await createQueuedMessageTestRig({ starting: true })
  const link = vi.fn()
  const deliveries = new ChatDeliveries(link)
  const root = await failedStart(deliveries, 'root')
  link.mockClear()
  const abort = new AbortController()
  const chats = chatHost(rig.host, async (attempt) => {
    if (attempt === 1) {
      expect(await rig!.sendNow(root)).toMatchObject({ ok: true })
    } else {
      abort.abort('connectors_disabled')
    }
  })

  const outcome = await deliveries.deliver(chats, KEY, CHAT, {
    text: 'next',
    deliveryId: 'd-next',
    signal: abort.signal
  })
  expect(outcome.outcome).toBe('refused')
  expect(link).not.toHaveBeenCalled()
  expect(deliveries.waiting(SESSION)).toBe(false)
})

function sqliteFullFromWriter(): Error {
  const db = new DatabaseSync(':memory:')
  try {
    db.exec('CREATE TABLE fill (x TEXT); PRAGMA max_page_count = 2;')
    const insert = db.prepare('INSERT INTO fill VALUES (?)')
    for (let i = 0; i < 64; i += 1) {
      insert.run('a'.repeat(4096))
    }
    throw new Error('expected node:sqlite to throw SQLITE_FULL')
  } catch (error) {
    return restoreJournalSqlFailure(
      journalSqlFailure(new JournalSqlBatchError('rolled-back', error))
    )
  } finally {
    db.close()
  }
}

it('refuses with disk_full when send-admission journal write hits SQLITE_FULL', async () => {
  rig = await createQueuedMessageTestRig({ starting: true })
  const link = vi.fn()
  const deliveries = new ChatDeliveries(link)
  const j = await journal()
  vi.spyOn(j, 'write').mockRejectedValueOnce(sqliteFullFromWriter())

  expect(
    await deliveries.deliver(chatHost(rig.host), KEY, CHAT, {
      text: 'check',
      deliveryId: 'd-full-write',
      signal: new AbortController().signal
    })
  ).toEqual({ outcome: 'refused', reason: 'disk_full' })
  expect(link).not.toHaveBeenCalled()
  expect(deliveries.waiting(SESSION)).toBe(false)
})

it('preserves journalStorageFull when mutation admission hits SQLITE_FULL', async () => {
  rig = await createQueuedMessageTestRig({ starting: true })
  vi.spyOn(rig.store, 'admitMutationOperation').mockRejectedValueOnce(sqliteFullFromWriter())
  const fence = rig.store.getRecord(SESSION)!.lease.runtimeFence

  await expect(
    rig.host.setOption(QUEUED_RIG_CALLER, {
      envelope: {
        ...rig.envelope(
          { key: 'model', value: 'gpt-5' },
          'agentSession.setOption',
          hostTestOperationId()
        ),
        expectedRuntimeFence: fence
      },
      key: 'model',
      value: 'gpt-5'
    })
  ).resolves.toMatchObject({
    ok: false,
    refusal: {
      code: 'agent_session_journal_unreadable',
      details: { reason: 'journalStorageFull' }
    }
  })
})

it('keeps agent_not_reachable for other send refusals', async () => {
  rig = await createQueuedMessageTestRig({ starting: true })
  const link = vi.fn()
  const deliveries = new ChatDeliveries(link)
  const j = await journal()
  const corrupt = restoreJournalSqlFailure(
    journalSqlFailure(
      new JournalSqlBatchError(
        'rolled-back',
        Object.assign(new Error('database disk image is malformed'), {
          code: 'ERR_SQLITE_ERROR',
          errcode: 11
        })
      )
    )
  )
  vi.spyOn(j, 'write').mockRejectedValueOnce(new Error('busy')).mockRejectedValueOnce(corrupt)

  expect(
    await deliveries.deliver(chatHost(rig.host), KEY, CHAT, {
      text: 'busy',
      deliveryId: 'd-busy',
      signal: new AbortController().signal
    })
  ).toEqual({ outcome: 'refused', reason: 'agent_not_reachable' })
  expect(
    await deliveries.deliver(chatHost(rig.host), KEY, CHAT, {
      text: 'corrupt',
      deliveryId: 'd-corrupt',
      signal: new AbortController().signal
    })
  ).toEqual({ outcome: 'refused', reason: 'agent_not_reachable' })
  expect(link).not.toHaveBeenCalled()
  expect(deliveries.waiting(SESSION)).toBe(false)
})
