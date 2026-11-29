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
  OPEN_REQUESTS_SQL,
  readOpenBotRequests,
  startBotRequestUntakenSweep,
  sweepUntakenBotRequests,
  UNTAKEN_START_LOOK_MS,
  type UntakenSweepReads
} from './bot-request-untaken-sweep'
import {
  registerUntakenBotRequestSweep,
  wakeUntakenBotRequestSweep
} from './bot-request-untaken-wake'
import { tellSenderPending } from './bot-request-sender-notice'
import {
  owedPendingNoticeWhy,
  owePendingNotice
} from '../../../../orchestration/db/bot-requests/bot-request-pending-notices'
import { releaseHeldBotMail } from '../../../../../bots/bot-paused-mail'

// A bot request delivered to a chat that never takes it (the M4 stall seen from the mailbox) tells
// its sender once, with the chat's hold when one is known, and never ends the request. Real
// orchestration database; the chat's facts are supplied.

const CHAT = `orca_session_id:${testOrcaSessionId('00000000-0000-4000-8000-0000000000c1')}`
const OTHER_CHAT = `orca_session_id:${testOrcaSessionId('00000000-0000-4000-8000-0000000000c2')}`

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

/** This database, as an older Orca left it, opened by the first Orca with pending words. */
function upgrade(): void {
  db.db.exec('DROP TABLE bot_request_pending_start')
  db.close()
  db = new OrchestrationDb(join(directory, 'orchestration.db'))
}
afterEach(() => {
  db.close()
  rmSync(directory, { recursive: true, force: true })
})

const runtime = ({
  ensureStructuredAgentSessionHost = async () => {}
}: { ensureStructuredAgentSessionHost?: () => Promise<void> } = {}) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the sweep and its notices read only these runtime members here
  ({
    getOrchestrationDb: () => db,
    bots: { list: () => [] },
    ensureStructuredAgentSessionHost,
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
    group = false,
    to = CHAT
  }: {
    purpose?: 'question' | 'handoff' | 'status'
    minutesAgo?: number
    group?: boolean
    to?: string
  } = {}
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
    message: { from: ASKER(), to, subject, type: purpose, runId }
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

const IDLE: ChatMailAdmitFacts = {
  attached: true,
  fenced: true,
  refusal: null,
  behindPrompt: false
}

const reads = (
  admit: ChatMailAdmitFacts = IDLE,
  { working = false, paused = false }: { working?: boolean; paused?: boolean } = {}
): UntakenSweepReads => ({
  paused: () => paused,
  facts: async () => ({ admit, working })
})

const sweep = (read: UntakenSweepReads = reads()) => sweepUntakenBotRequests(runtime(), db, read)

const untaken = (): string[] => readOpenBotRequests(db).due

const askerMail = (): { body: string; thread: unknown }[] =>
  db.db
    .prepare('SELECT body, thread_id FROM messages WHERE to_handle = ? ORDER BY sequence')
    .all(ASKER())
    .map((row) => ({ body: String(row.body), thread: row.thread_id }))

const owe = (id: string): void => {
  db.db.prepare(`UPDATE messages SET delivered_at = datetime('now') WHERE id = ?`).run(id)
  db.db
    .prepare(
      `INSERT INTO structured_mail_sends (mailbox_handle, message_id, session_id, operation_id, minted_at_ms)
       VALUES (?, ?, 'chat', ?, 0)`
    )
    .run(CHAT, id, `op-${id}`)
}

/** Fake timers for the sweep's own scheduling; SQLite's clock stays real. */
async function withFakeTimers(run: () => Promise<void>): Promise<void> {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    await run()
  } finally {
    vi.useRealTimers()
  }
}

it('tells the sender once that a request sits untaken in an idle chat, naming no thread', async () => {
  const r1 = request('review this')

  await sweep()
  await sweep()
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
  await sweep(reads({ ...IDLE, behindPrompt: true }))
  request('at the limit', { purpose: 'handoff' })
  await sweep(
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

it('says nothing while the chat works, while its bot is paused, or while its facts are unreadable', async () => {
  request('busy')
  expect(await sweep(reads(IDLE, { working: true }))).toBe(1)
  expect(await sweep(reads(IDLE, { paused: true }))).toBe(0)
  // A read that fails right now is not an idle chat: the request waits for a later look.
  expect(await sweep({ paused: () => false, facts: async () => null })).toBe(1)
  expect(askerMail()).toEqual([])
})

it('looks only at open, unread, owed questions and handoffs to a chat, sent since pending words began', async () => {
  request('before pending words began')
  upgrade()
  request('too new', { minutesAgo: 14 })
  request('status', { purpose: 'status' })
  request('a room request', { group: true })
  request('to a Run', { to: `run:${runId}` })
  const read = request('already read')
  db.markAsRead([read], { kind: 'orca' })
  const answered = request('answered')
  db.recordBotAnswer(answered)
  // Handed over as a pointer: delivered, no send left, unread; its agent may already have it.
  const pointer = request('pointer')
  db.db.prepare(`UPDATE messages SET delivered_at = datetime('now') WHERE id = ?`).run(pointer)
  // Still owed by the chat's lane: delivered (reserved) with its send recorded.
  const owed = request('owed')
  owe(owed)

  expect(untaken()).toEqual([owed])
})

it('reads every open request, so requests passed over never hide later ones', async () => {
  // Many to a paused bot's chat, then one to a chat that is idle.
  for (let index = 0; index < 51; index += 1) {
    request(`paused ${index}`, { to: OTHER_CHAT })
  }
  const r1 = request('idle')
  expect(untaken()).toHaveLength(52)

  await sweep({
    paused: (sessionId) => OTHER_CHAT.endsWith(sessionId),
    facts: async () => ({ admit: IDLE, working: false })
  })
  expect(askerMail()).toEqual([{ body: expect.stringContaining(r1), thread: null }])
})

it('never tells a request read, or ended, while its chat was being read', async () => {
  const r1 = request('taken meanwhile')
  const r2 = request('answered meanwhile')
  await sweep({
    paused: () => false,
    facts: async () => {
      db.markAsRead([r1], { kind: 'orca' })
      db.recordBotAnswer(r2)
      return { admit: IDLE, working: false }
    }
  })
  expect(askerMail()).toEqual([])
})

it('tells once when two passes run at the same time', async () => {
  const r1 = request('raced')
  await Promise.all([sweep(), sweep()])
  expect(askerMail()).toEqual([{ body: expect.stringContaining(r1), thread: null }])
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
  expect(untaken()).toEqual([r1])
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

it('looks soon after start at requests a restart left open, then goes idle', async () => {
  await withFakeTimers(async () => {
    // Sent before this runtime started, untaken since.
    request('sent before the restart', { minutesAgo: 30 })
    const stop = startBotRequestUntakenSweep(runtime(), db, () => true, reads())
    expect(vi.getTimerCount()).toBe(1)
    await vi.advanceTimersByTimeAsync(UNTAKEN_START_LOOK_MS)
    expect(askerMail()).toHaveLength(1)
    expect(vi.getTimerCount()).toBe(0)
    stop()
  })
})

it('keeps a wake that came before the sweep started, and looks once it can', async () => {
  await withFakeTimers(async () => {
    const live = runtime()
    // The sweep loads lazily; a wake for a due request comes first, due well before the start look.
    request('early')
    wakeUntakenBotRequestSweep(live, 1_000)
    const stop = startBotRequestUntakenSweep(live, db, () => true, reads())
    await vi.advanceTimersByTimeAsync(1_000)
    expect(askerMail()).toHaveLength(1)
    stop()
  })
})

it('looks once a sent request could be untaken, then goes idle', async () => {
  await withFakeTimers(async () => {
    const live = runtime()
    const stop = startBotRequestUntakenSweep(live, db, () => true, reads())
    await vi.advanceTimersByTimeAsync(UNTAKEN_START_LOOK_MS)
    expect(vi.getTimerCount()).toBe(0)
    const r1 = request('review this', { minutesAgo: 0 })
    wakeUntakenBotRequestSweep(live)
    expect(vi.getTimerCount()).toBe(1)
    db.db
      .prepare(
        `UPDATE bot_requests SET created_at = datetime('now', '-16 minutes') WHERE message_id = ?`
      )
      .run(r1)
    await vi.advanceTimersByTimeAsync(16 * 60_000)
    expect(askerMail()).toHaveLength(1)
    expect(vi.getTimerCount()).toBe(0)
    stop()
  })
})

it('looks again, with a growing wait, while the chat works on, or after a pass fails', async () => {
  await withFakeTimers(async () => {
    request('busy')
    const stop = startBotRequestUntakenSweep(
      runtime(),
      db,
      () => true,
      reads(IDLE, { working: true })
    )
    await vi.advanceTimersByTimeAsync(UNTAKEN_START_LOOK_MS)
    expect(askerMail()).toEqual([])
    expect(vi.getTimerCount()).toBe(1)
    stop()
    expect(vi.getTimerCount()).toBe(0)

    const failing = startBotRequestUntakenSweep(runtime(), db, () => true, {
      paused: () => {
        throw new Error('records unreadable')
      },
      facts: async () => null
    })
    await vi.advanceTimersByTimeAsync(UNTAKEN_START_LOOK_MS)
    expect(vi.getTimerCount()).toBe(1)
    failing()
  })
})

it('a stopped sweep never unregisters the sweep that replaced it, nor wakes again', async () => {
  await withFakeTimers(async () => {
    const live = runtime()
    const old = startBotRequestUntakenSweep(live, db, () => true, reads())
    // The runtime opened a new database; its sweep replaces the old one.
    const newer = startBotRequestUntakenSweep(live, db, () => true, reads())
    old()
    await vi.advanceTimersByTimeAsync(UNTAKEN_START_LOOK_MS)
    expect(vi.getTimerCount()).toBe(0)
    // The newer sweep still answers wakes; the stopped one arms nothing.
    wakeUntakenBotRequestSweep(live)
    expect(vi.getTimerCount()).toBe(1)
    newer()
    expect(vi.getTimerCount()).toBe(0)
  })
})

it('a restart while a request waits looks again when it turns untaken, not only at start', async () => {
  await withFakeTimers(async () => {
    // Sent five minutes before this runtime started: not yet untaken at its first look.
    const r1 = request('sent before the restart', { minutesAgo: 5 })
    const stop = startBotRequestUntakenSweep(runtime(), db, () => true, reads())
    await vi.advanceTimersByTimeAsync(UNTAKEN_START_LOOK_MS)
    expect(askerMail()).toEqual([])
    // Its own due time is armed from the database, with no send to wake it.
    expect(vi.getTimerCount()).toBe(1)
    db.db
      .prepare(
        `UPDATE bot_requests SET created_at = datetime('now', '-16 minutes') WHERE message_id = ?`
      )
      .run(r1)
    await vi.advanceTimersByTimeAsync(11 * 60_000)
    expect(askerMail()).toEqual([{ body: expect.stringContaining(r1), thread: null }])
    expect(vi.getTimerCount()).toBe(0)
    stop()
  })
})

it('a request whose look fails waits for a later pass and never hides the others', async () => {
  request('unreadable chat', { to: OTHER_CHAT })
  const r2 = request('idle chat')
  const waiting = await sweep({
    paused: () => false,
    facts: async (sessionId) => {
      if (OTHER_CHAT.endsWith(sessionId)) {
        throw new Error('host read failed')
      }
      return { admit: IDLE, working: false }
    }
  })
  expect(waiting).toBe(1)
  expect(askerMail()).toEqual([{ body: expect.stringContaining(r2), thread: null }])
})

it('reads each chat once in a pass, however many requests wait on it', async () => {
  request('first', { to: OTHER_CHAT })
  request('second', { to: OTHER_CHAT })
  request('third')
  const facts = vi.fn(async () => ({ admit: IDLE, working: true }))
  expect(await sweep({ paused: () => false, facts })).toBe(3)
  expect(facts).toHaveBeenCalledTimes(2)
})

it('a sweep whose database was replaced looks no more, and hands a later wake to its successor', async () => {
  await withFakeTimers(async () => {
    const live = runtime()
    let oldIsCurrent = true
    const oldFacts = vi.fn(async () => ({ admit: IDLE, working: false }))
    startBotRequestUntakenSweep(live, db, () => oldIsCurrent, {
      paused: () => false,
      facts: oldFacts
    })
    // The runtime opened a new database; the new sweep has not loaded yet when a request arrives.
    oldIsCurrent = false
    const r1 = request('due across the swap')
    // Due well before the successor's own start look, so only the handed-over wake can find it.
    wakeUntakenBotRequestSweep(live, 1_000)
    // The old sweep stopped itself, its own timers with it.
    expect(vi.getTimerCount()).toBe(0)
    const stop = startBotRequestUntakenSweep(live, db, () => true, reads())
    await vi.advanceTimersByTimeAsync(1_000)
    expect(askerMail()).toEqual([{ body: expect.stringContaining(r1), thread: null }])
    expect(oldFacts).not.toHaveBeenCalled()
    stop()
  })
})

it('an old sweep whose timer fires after its database was replaced reads nothing and arms nothing', async () => {
  await withFakeTimers(async () => {
    request('open across the swap', { minutesAgo: 30 })
    let current = true
    const facts = vi.fn(async () => ({ admit: IDLE, working: false }))
    startBotRequestUntakenSweep(runtime(), db, () => current, { paused: () => false, facts })
    current = false
    await vi.advanceTimersByTimeAsync(UNTAKEN_START_LOOK_MS)
    expect(facts).not.toHaveBeenCalled()
    expect(askerMail()).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })
})

const owedRows = (): unknown[] =>
  db.db
    .prepare('SELECT message_id FROM bot_request_pending_owed')
    .all()
    .map((row) => row.message_id)

it('gives a Retry card word decided before its sender could be verified, once it can be', async () => {
  // Not yet untaken, and its chat works now: the decided word still goes, as decided.
  const r1 = request('card', { minutesAgo: 1 })
  db.db
    .prepare('UPDATE messages SET from_handle = ? WHERE id = ?')
    .run(`orca_session_id:${testOrcaSessionId('00000000-0000-4000-8000-0000000000a2')}`, r1)
  owePendingNotice(db, r1, JSON.stringify({ kind: 'not-started', card: true, reason: 'timed out' }))
  const busy = reads(IDLE, { working: true })
  expect(await sweep(busy)).toBe(1)
  expect(askerMail()).toEqual([])

  // The sender can be verified now.
  db.db.prepare('UPDATE messages SET from_handle = ? WHERE id = ?').run(ASKER(), r1)
  expect(await sweep(busy)).toBe(0)
  const told = askerMail()
  expect(told).toEqual([{ body: expect.stringContaining('Retry card'), thread: null }])
  expect(told[0]?.body).toContain('timed out')
  expect(owedRows()).toEqual([])
})

it('a request waiting longer than a day is still told once its chat can be read', async () => {
  const r1 = request('waited', { minutesAgo: 30 * 60 })
  expect(await sweep({ paused: () => false, facts: async () => null })).toBe(1)
  await sweep()
  expect(askerMail()).toEqual([{ body: expect.stringContaining(r1), thread: null }])
})

it('the first database with pending words never tells requests sent before them', async () => {
  request('sent before the upgrade', { minutesAgo: 60 })
  upgrade()
  expect(untaken()).toEqual([])
  const r2 = request('sent after it')
  expect(untaken()).toEqual([r2])
  // The floor is written once: opening the database again keeps it.
  const floor = () =>
    db.db.prepare('SELECT after_sequence FROM bot_request_pending_start').get()?.after_sequence
  const kept = floor()
  db.close()
  db = new OrchestrationDb(join(directory, 'orchestration.db'))
  expect(floor()).toBe(kept)
})

it('a request sent in the same second as the upgrade, just before it, is never told or saved', async () => {
  const r1 = request('the same second', { minutesAgo: 0 })
  upgrade()
  // A decided word for it would be due at once; it is neither saved nor told.
  owePendingNotice(db, r1, JSON.stringify({ kind: 'not-started', card: true }))
  expect(owedPendingNoticeWhy(db, r1)).toBeUndefined()
  expect(untaken()).toEqual([])
  await sweep()
  expect(askerMail()).toEqual([])
})

it('a restart after a long downtime looks at requests from before it, even with newer mail first', async () => {
  await withFakeTimers(async () => {
    // Sent two days ago, shortly before Orca went down.
    const r1 = request('before the downtime', { minutesAgo: 2 * 24 * 60 })
    db.db
      .prepare(`UPDATE messages SET created_at = datetime('now', '-2 days') WHERE id = ?`)
      .run(r1)
    // New mail arrives as Orca comes back, before the sweep has loaded.
    db.insertMessage({
      from: ASKER(),
      to: OTHER_CHAT,
      subject: 'hello',
      body: 'hi',
      type: 'status'
    })
    const stop = startBotRequestUntakenSweep(runtime(), db, () => true, reads())
    await vi.advanceTimersByTimeAsync(UNTAKEN_START_LOOK_MS)
    expect(askerMail()).toEqual([{ body: expect.stringContaining(r1), thread: null }])
    stop()
  })
})

it('a sweep running across a sleep longer than a day still tells a request from before it', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  try {
    const r1 = request('before the sleep', { minutesAgo: 1 })
    const stop = startBotRequestUntakenSweep(runtime(), db, () => true, reads())
    // The computer sleeps for over a day; the request is that much older when it wakes.
    vi.setSystemTime(Date.now() + 25 * 60 * 60_000)
    db.db
      .prepare(
        `UPDATE bot_requests SET created_at = datetime('now', '-25 hours') WHERE message_id = ?`
      )
      .run(r1)
    await vi.advanceTimersByTimeAsync(UNTAKEN_START_LOOK_MS)
    expect(askerMail()).toEqual([{ body: expect.stringContaining(r1), thread: null }])
    stop()
  } finally {
    vi.useRealTimers()
  }
})

it('a paused chat keeps a decided word for when its bot resumes', async () => {
  await withFakeTimers(async () => {
    const r1 = request('card')
    owePendingNotice(db, r1, JSON.stringify({ kind: 'not-started', card: true }))
    let paused = true
    const stop = startBotRequestUntakenSweep(runtime(), db, () => true, {
      paused: () => paused,
      facts: async () => ({ admit: IDLE, working: false })
    })
    await vi.advanceTimersByTimeAsync(UNTAKEN_START_LOOK_MS)
    expect(askerMail()).toEqual([])
    // Still armed while paused.
    expect(vi.getTimerCount()).toBe(1)
    expect(owedRows()).toEqual([r1])
    paused = false
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(askerMail()).toEqual([{ body: expect.stringContaining('Retry card'), thread: null }])
    stop()
  })
})

it('resuming a bot wakes the sweep for the requests its pause held', () => {
  const owner = {
    getOrchestrationDb: () => db,
    bots: { list: () => [] },
    notifyMessageArrived: () => {},
    redriveStructuredSessionMail: () => {}
  }
  const wake = vi.fn()
  registerUntakenBotRequestSweep(owner, wake)
  releaseHeldBotMail(owner, { id: 'helper' })
  expect(wake).toHaveBeenCalled()
})

it('a later decided word replaces the one saved, so a Retry card is never lost', () => {
  const r1 = request('kept as a card later')
  owePendingNotice(db, r1, JSON.stringify({ kind: 'not-started', card: false }))
  owePendingNotice(db, r1, JSON.stringify({ kind: 'not-started', card: true }))
  expect(owedPendingNoticeWhy(db, r1)).toContain('"card":true')
})

it('drops a saved word whose mail its chat no longer owes', async () => {
  const r1 = request('handed over as a pointer')
  owePendingNotice(db, r1, JSON.stringify({ kind: 'not-started', card: false }))
  db.db.prepare(`UPDATE messages SET delivered_at = datetime('now') WHERE id = ?`).run(r1)
  await sweep()
  expect(owedRows()).toEqual([])
  expect(askerMail()).toEqual([])
})

it('looks again after a pass that could not read when requests are due', async () => {
  await withFakeTimers(async () => {
    const prepare = db.db.prepare.bind(db.db)
    let failing = true
    const spy = vi.spyOn(db.db, 'prepare').mockImplementation((sql: string) => {
      if (failing && sql.includes('due_in')) {
        throw new Error('database busy')
      }
      return prepare(sql)
    })
    try {
      const stop = startBotRequestUntakenSweep(runtime(), db, () => true, reads())
      await vi.advanceTimersByTimeAsync(UNTAKEN_START_LOOK_MS)
      // Nothing was open, yet the failed read leaves a later look armed.
      expect(vi.getTimerCount()).toBe(1)
      failing = false
      await vi.advanceTimersByTimeAsync(5 * 60_000)
      expect(vi.getTimerCount()).toBe(0)
      stop()
    } finally {
      spy.mockRestore()
    }
  })
})

it('a long pass does not push back the next request due, counted from when it was read', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  const prepare = db.db.prepare.bind(db.db)
  let openReads = 0
  let slowReads = 0
  const spy = vi.spyOn(db.db, 'prepare').mockImplementation((sql: string) => {
    if (sql === OPEN_REQUESTS_SQL) {
      openReads += 1
    }
    return prepare(sql)
  })
  try {
    request('due now')
    // Due about five minutes after the pass reads it.
    request('due soon', { minutesAgo: 10 })
    const stop = startBotRequestUntakenSweep(runtime(), db, () => true, {
      paused: () => false,
      // The pass's read of the due request's chat takes ten minutes; the read before its word is quick.
      facts: () => {
        slowReads += 1
        return slowReads > 1
          ? Promise.resolve({ admit: IDLE, working: false })
          : new Promise((resolve) => {
              // ast-grep-ignore: test-no-real-time-wait -- fake timers
              setTimeout(() => resolve({ admit: IDLE, working: false }), 10 * 60_000)
            })
      }
    })
    await vi.advanceTimersByTimeAsync(UNTAKEN_START_LOOK_MS + 10 * 60_000)
    expect(openReads).toBe(1)
    // The second request has been due since mid-pass: it is looked at a second after, not five minutes.
    await vi.advanceTimersByTimeAsync(2_000)
    expect(openReads).toBe(2)
    stop()
  } finally {
    spy.mockRestore()
    vi.useRealTimers()
  }
})

it('tells the sender of a request waiting behind a prompt, even while the turn runs', async () => {
  const r1 = request('behind a running prompt')
  expect(await sweep(reads({ ...IDLE, behindPrompt: true }, { working: true }))).toBe(0)
  expect(askerMail()).toEqual([{ body: expect.stringContaining('open prompt'), thread: null }])
  expect(askerMail()[0]?.body).toContain(r1)
})

it('a pass still reading when its sweep stops tells no one', async () => {
  await withFakeTimers(async () => {
    request('in flight')
    let release: () => void = () => {}
    const stop = startBotRequestUntakenSweep(runtime(), db, () => true, {
      paused: () => false,
      facts: () =>
        new Promise((resolve) => {
          release = () => resolve({ admit: IDLE, working: false })
        })
    })
    await vi.advanceTimersByTimeAsync(UNTAKEN_START_LOOK_MS)
    stop()
    release()
    await vi.advanceTimersByTimeAsync(0)
    expect(askerMail()).toEqual([])
  })
})

it('a pause saved while a pass reads the chat holds the word', async () => {
  request('paused meanwhile')
  let paused = false
  const waiting = await sweep({
    paused: () => paused,
    facts: async () => {
      paused = true
      return { admit: IDLE, working: false }
    }
  })
  expect(waiting).toBe(0)
  expect(askerMail()).toEqual([])
})

it('keeps a request for a later look when the prompt it waited behind is answered before its word', async () => {
  request('prompt answered meanwhile')
  let read = 0
  const waiting = await sweep({
    paused: () => false,
    facts: async () => {
      read += 1
      // The pass reads the chat stopped at a prompt; by the word, the person answered and the turn runs.
      return read === 1
        ? { admit: { ...IDLE, behindPrompt: true }, working: true }
        : { admit: IDLE, working: true }
    }
  })
  expect(waiting).toBe(1)
  expect(askerMail()).toEqual([])
})

it('a pass whose sweep stops reads no further chat or sender', async () => {
  const r1 = request('first')
  request('second', { to: OTHER_CHAT })
  // The first asker is a chat, so telling it would first install the session records.
  db.db
    .prepare('UPDATE messages SET from_handle = ? WHERE id = ?')
    .run(`orca_session_id:${testOrcaSessionId('00000000-0000-4000-8000-0000000000a2')}`, r1)
  let live = true
  const ensure = vi.fn(async () => {})
  const facts = vi.fn(async () => {
    // The sweep stops while the first chat is being read.
    live = false
    return { admit: IDLE, working: false }
  })
  const waiting = await sweepUntakenBotRequests(
    runtime({ ensureStructuredAgentSessionHost: ensure }),
    db,
    { paused: () => false, facts },
    undefined,
    () => live
  )
  expect(waiting).toBe(0)
  expect(facts).toHaveBeenCalledTimes(1)
  expect(ensure).not.toHaveBeenCalled()
  expect(askerMail()).toEqual([])
})

it('a sweep that stops while its sender records install reads the chat no more', async () => {
  const r1 = request('stopped during records')
  db.db
    .prepare('UPDATE messages SET from_handle = ? WHERE id = ?')
    .run(`orca_session_id:${testOrcaSessionId('00000000-0000-4000-8000-0000000000a2')}`, r1)
  let live = true
  const facts = vi.fn(async () => ({ admit: IDLE, working: false }))
  await sweepUntakenBotRequests(
    runtime({
      ensureStructuredAgentSessionHost: async () => {
        live = false
      }
    }),
    db,
    { paused: () => false, facts },
    undefined,
    () => live
  )
  // Only the pass's own read; none again before a word that will not be given.
  expect(facts).toHaveBeenCalledTimes(1)
  expect(askerMail()).toEqual([])
})
