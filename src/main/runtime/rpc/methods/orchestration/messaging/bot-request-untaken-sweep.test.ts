import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { testOrcaSessionId } from '../../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import type { BotRequestRecord } from '../../../../../bots/bot-request-view'
import type { ChatMailAdmitFacts } from '../../../../orchestration/mailbox/delivery-hold/mailbox-delivery-hold'
import { PeerMailRelayPayload } from '../../../../../../shared/rpc-contract/orchestration/orchestration-peer-mail-params'
import { settlePeerQuestionsOut } from '../../../../orchestration/federation/peer-mail/peer-questions-out'
import {
  selectUntakenBotRequests,
  startBotRequestUntakenSweep,
  sweepUntakenBotRequests
} from './bot-request-untaken-sweep'
import { wakeUntakenBotRequestSweep } from './bot-request-untaken-wake'
import { tellSenderPending } from './bot-request-sender-notice'

// A bot request delivered to a chat that never takes it (the M4 stall seen from the mailbox) tells
// its sender once, with the chat's hold when one is known, and never ends the request. Real
// orchestration database; the chat's facts are supplied.

const CHAT = `orca_session_id:${testOrcaSessionId('00000000-0000-4000-8000-0000000000c1')}`

let directory = ''
let db: OrchestrationDb
let runId = ''

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'orca-bot-request-untaken-'))
  db = new OrchestrationDb(join(directory, 'orchestration.db'))
  runId = db.createRun({
    objective: 'asker',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: testOrcaSessionId('00000000-0000-4000-8000-00000000a5c0')
  }).id
})
afterEach(() => {
  db.close()
  rmSync(directory, { recursive: true, force: true })
})

const runtime = () =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the sweep and its notices read only these runtime members here
  ({
    getOrchestrationDb: () => db,
    bots: { list: () => [] },
    ensureStructuredAgentSessionHost: async () => {},
    notifyMessageArrived: () => {},
    readMachineName: () => 'Server',
    orchestrationSenderNames: { sender: () => ({ name: 'Helper', party: {} }) }
  }) as never

const ASKER = () => `run:${runId}`

function request(
  subject: string,
  {
    purpose = 'question',
    minutesAgo = 16,
    group = false
  }: { purpose?: 'question' | 'handoff' | 'status'; minutesAgo?: number; group?: boolean } = {}
): string {
  // A room's request carries its room scope; only its presence matters here.
  const record: Omit<BotRequestRecord, 'group'> & { group?: { groupId: string } } = {
    fromBotId: 'asker',
    fromBotName: 'Asker',
    toBotId: 'helper',
    toBotName: 'Helper',
    purpose,
    depth: 1,
    askers: [],
    request: null,
    conversation: null,
    ...(group ? { group: { groupId: 'room' } } : {})
  }
  const admitted = db.admitBotRequest({
    rootKey: subject,
    fromBotId: 'asker',
    toBotId: 'helper',
    purpose,
    depth: 1,
    record: JSON.stringify(record),
    message: { from: ASKER(), to: CHAT, subject, type: purpose, runId }
  })
  if (admitted.kind !== 'sent') {
    throw new Error(`not admitted: ${admitted.kind}`)
  }
  const id = admitted.message.id
  db.db
    .prepare(`UPDATE bot_requests SET created_at = datetime('now', ?) WHERE message_id = ?`)
    .run(`-${minutesAgo} minutes`, id)
  return id
}

const sqliteTime = (modifier: string): string => {
  const value = db.db.prepare('SELECT datetime(?, ?) AS t').get('now', modifier)?.t
  return String(value)
}

const IDLE: ChatMailAdmitFacts = {
  attached: true,
  fenced: true,
  refusal: null,
  behindPrompt: false
}

const reads = (
  admit: ChatMailAdmitFacts = IDLE,
  { working = false, paused = false }: { working?: boolean; paused?: boolean } = {}
) => ({
  paused: () => paused,
  facts: async () => ({ admit, working })
})

const sweep = (since: string, read = reads()) => sweepUntakenBotRequests(runtime(), db, since, read)

const askerMail = (): { body: string; thread: unknown }[] =>
  db.db
    .prepare('SELECT body, thread_id FROM messages WHERE to_handle = ? ORDER BY sequence')
    .all(ASKER())
    .map((row) => ({ body: String(row.body), thread: row.thread_id }))

it('tells the sender once that a request sits untaken in an idle chat, naming no thread', async () => {
  const r1 = request('review this')
  const since = sqliteTime('-1 hour')

  await sweep(since)
  await sweep(since)
  const told = askerMail()
  expect(told).toEqual([
    {
      body: expect.stringContaining(`Helper's chat hasn't taken your question ${r1}`),
      thread: null
    }
  ])
  expect(told[0]?.body).toContain("don't send it again")
  expect(db.getBotRequestOutcome(r1)).toBeNull()
  expect(db.getMessageById(r1)?.read).toBe(0)
})

it('words the chat hold: a prompt waiting on a person, or a usage limit', async () => {
  request('behind a prompt')
  await sweep(sqliteTime('-1 hour'), reads({ ...IDLE, behindPrompt: true }))
  request('at the limit', { purpose: 'handoff' })
  await sweep(
    sqliteTime('-1 hour'),
    reads({
      ...IDLE,
      failedTurn: { usageLimit: { state: 'off', resetsAt: 1_800_000_000_000, off: 'setting' } }
    })
  )
  expect(askerMail().map((mail) => mail.body)).toEqual([
    expect.stringContaining('open prompt'),
    expect.stringContaining('usage limit')
  ])
})

it('says nothing while the chat works, or while its bot is paused', async () => {
  request('busy')
  await sweep(sqliteTime('-1 hour'), reads(IDLE, { working: true }))
  await sweep(sqliteTime('-1 hour'), reads(IDLE, { paused: true }))
  expect(askerMail()).toEqual([])
})

it('looks only at open, unread, owed questions and handoffs in the window', async () => {
  request('too new', { minutesAgo: 14 })
  request('too old', { minutesAgo: 25 * 60 })
  request('status', { purpose: 'status' })
  request('a room request', { group: true })
  const read = request('already read')
  db.markAsRead([read], { kind: 'orca' })
  const answered = request('answered')
  db.recordBotAnswer(answered)
  // Handed over as a pointer: delivered, no send left, unread; its agent may already have it.
  const pointer = request('pointer')
  db.db.prepare(`UPDATE messages SET delivered_at = datetime('now') WHERE id = ?`).run(pointer)
  // Still owed by the chat's lane: delivered (reserved) with its send recorded.
  const owed = request('owed')
  db.db.prepare(`UPDATE messages SET delivered_at = datetime('now') WHERE id = ?`).run(owed)
  db.db
    .prepare(
      `INSERT INTO structured_mail_sends (mailbox_handle, message_id, session_id, operation_id, minted_at_ms)
       VALUES (?, ?, 'chat', 'op-1', 0)`
    )
    .run(CHAT, owed)

  expect(selectUntakenBotRequests(db, sqliteTime('-2 days'))).toEqual([owed])
})

it('counts only requests sent since the sweep began, whatever form its start time takes', async () => {
  const r1 = request('since')
  expect(selectUntakenBotRequests(db, sqliteTime('now'))).toEqual([])
  // An ISO start time on the same UTC day compares as a time, not as text.
  const iso = String(
    db.db.prepare(`SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-1 hour') AS t`).get()?.t
  )
  expect(selectUntakenBotRequests(db, iso)).toEqual([r1])
})

it("claims nothing for a sender Orca can't verify yet, so a later pass still tells it", () => {
  const r1 = request('from a chat')
  // The asker is a chat this host has no session records for yet.
  db.db
    .prepare('UPDATE messages SET from_handle = ? WHERE id = ?')
    .run(`orca_session_id:${testOrcaSessionId('00000000-0000-4000-8000-0000000000a2')}`, r1)

  expect(tellSenderPending(runtime(), db, db.getMessageById(r1)!, { kind: 'untaken' })).toBe(
    'unverified'
  )
  expect(selectUntakenBotRequests(db, sqliteTime('-1 hour'))).toEqual([r1])
})

it('tells a paired sender over its conversation in mail nothing there reads as the request ending', () => {
  const r1 = request('from a paired computer')
  db.linkPeerMailMessage({
    conversationId: 'peerconv_test',
    peerFingerprint: 'fingerprint',
    messageId: r1,
    senderLabel: 'Asker on Laptop'
  })

  expect(
    tellSenderPending(runtime(), db, db.getMessageById(r1)!, {
      kind: 'not-started',
      card: false
    })
  ).toBe('told')
  const rows = db.db
    .prepare('SELECT payload FROM federation_relay_items WHERE dispatch_id = ?')
    .all('peerconv_test')
  expect(rows).toHaveLength(1)
  const payload = PeerMailRelayPayload.parse(JSON.parse(String(rows[0]?.payload)))
  expect(payload).toMatchObject({ threadId: null })
  expect(payload.replyTo).toBeUndefined()
  expect(payload.notice).toBeUndefined()
  expect(payload.botAnswer).toBeUndefined()

  // The asking computer's open question stays open when this arrives.
  db.db
    .prepare(
      `INSERT INTO peer_questions_out (message_id, conversation_id, environment_id, peer_fingerprint, asker, awaiting)
       VALUES (?, 'home-conv', 'env', 'fp', 'asker', 1)`
    )
    .run(r1)
  settlePeerQuestionsOut(db, 'home-conv', payload)
  expect(
    db.db.prepare('SELECT awaiting FROM peer_questions_out WHERE message_id = ?').get(r1)?.awaiting
  ).toBe(1)
  // Its one word is spent.
  expect(tellSenderPending(runtime(), db, db.getMessageById(r1)!, { kind: 'untaken' })).toBe(
    'skipped'
  )
})

it('schedules nothing while idle, looks once a sent request could be untaken, then goes idle', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const live = runtime()
    const stop = startBotRequestUntakenSweep(live, db, () => true, reads(), sqliteTime('-1 hour'))
    expect(vi.getTimerCount()).toBe(0)
    const r1 = request('review this', { minutesAgo: 0 })
    wakeUntakenBotRequestSweep(live)
    expect(vi.getTimerCount()).toBe(1)
    // By the time the look runs, the request is past its fifteen minutes.
    db.db
      .prepare(
        `UPDATE bot_requests SET created_at = datetime('now', '-16 minutes') WHERE message_id = ?`
      )
      .run(r1)
    await vi.advanceTimersByTimeAsync(16 * 60_000)
    expect(askerMail()).toHaveLength(1)
    expect(vi.getTimerCount()).toBe(0)
    stop()
  } finally {
    vi.useRealTimers()
  }
})

it('looks again, with a growing wait, while the chat works on', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const live = runtime()
    const stop = startBotRequestUntakenSweep(
      live,
      db,
      () => true,
      reads(IDLE, { working: true }),
      sqliteTime('-1 hour')
    )
    request('busy')
    wakeUntakenBotRequestSweep(live)
    await vi.advanceTimersByTimeAsync(16 * 60_000)
    expect(askerMail()).toEqual([])
    expect(vi.getTimerCount()).toBe(1)
    stop()
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    vi.useRealTimers()
  }
})
