import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { CONNECTOR_REPLIES_OUTBOX_FEATURE } from '../../shared/connectors/connector-cloud-contract'
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import type { ConnectorFailure } from './connector-cloud-request'
import { ConnectorTurnEvents } from './connector-turn-events'

const dirs: string[] = []
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })))

const row: JournalConnectorReplyRow = {
  account: 'ada',
  deliveryId: 'd1',
  conversation: { source: 'slack', externalId: 'T0TEAM:C0CHANNEL:1.0:U0BOT' },
  sessionId: 'chat-1',
  epoch: 'e',
  messageId: 'm1',
  queued: false,
  fill: { outcome: 'answered', answerDeliveryId: 'd1', prose: 'The fix is in.', filledAt: 1 }
}

const refusal = (status: number, error: string): ConnectorFailure => ({
  ok: false,
  status,
  error,
  retryAfterMs: null
})

/** Whether the row goes again under the same hello, and how often it is posted under a next hello
 *  that switched to the /replies route, after the cloud refused it with `failure`. */
async function sentAgainAfter(
  failure: ConnectorFailure
): Promise<{ sameHello: boolean; postedNext: number }> {
  let posted = 0
  const dir = mkdtempSync(join(tmpdir(), 'orca-reply-refused-'))
  dirs.push(dir)
  const events = new ConnectorTurnEvents(dir, 'ada', undefined, {
    journal: () => ({
      read: async () => [row],
      readOwed: async (_account, after) => (after === null ? [row] : []),
      fillOutcomes: async () => false,
      sent: async () => {}
    }),
    onOwed: () => {},
    post: async () => {
      posted += 1
      return { ok: true, value: {} }
    },
    hostName: () => 'laptop'
  })
  events.useCloudFeatures(new Set([CONNECTOR_REPLIES_OUTBOX_FEATURE]))
  events.useReplyFlush(() => {})
  await events.drainReplies()
  const head = events.next(1)
  expect(head?.batch.map((event) => event.kind)).toEqual(['reply'])
  events.refused(head!.stamp, failure)
  await events.drainReplies()
  const sameHello = events.next(1) !== null
  // A new hello, here one that switched replies to /replies, gives it another chance.
  events.useCloudFeatures(new Set())
  events.resetLive()
  await events.drainReplies()
  events.clear()
  return { sameHello, postedNext: posted }
}

it('holds a reply refused as invalid until the next hello, and keeps sending one that does not stand yet', async () => {
  expect(await sentAgainAfter(refusal(400, 'invalid_request'))).toEqual({
    sameHello: false,
    postedNext: 1
  })
  expect(await sentAgainAfter(refusal(503, 'reply_not_accepted'))).toEqual({
    sameHello: true,
    postedNext: 1
  })
})

it('tracks replyOrTurnEndPending and fires onRepliesSettled strictly after journal.sent commits or on drop', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-reply-settled-'))
  dirs.push(dir)
  const order: string[] = []
  let finishSent!: () => void
  const events = new ConnectorTurnEvents(dir, 'ada', undefined, {
    journal: () => ({
      read: async () => [row],
      readOwed: async (_account, after) => (after === null ? [row] : []),
      fillOutcomes: async () => false,
      sent: async () => {
        order.push('sent-start')
        await new Promise<void>((r) => void (finishSent = r))
        order.push('sent-end')
      }
    }),
    onOwed: () => {},
    onRepliesSettled: (externalId) => order.push(`settled:${externalId ?? ''}`),
    post: async () => ({ ok: true, value: {} }),
    hostName: () => 'laptop'
  })
  events.useCloudFeatures(new Set([CONNECTOR_REPLIES_OUTBOX_FEATURE]))
  events.useReplyFlush(() => {})
  expect(events.replyOrTurnEndPending(row.conversation)).toBe(false)
  await events.drainReplies()
  expect(events.replyOrTurnEndPending(row.conversation)).toBe(true)

  events.accepted(events.next(1)!.stamp)
  expect(events.replyOrTurnEndPending(row.conversation)).toBe(false)
  await Promise.resolve()
  expect(order).toEqual(['sent-start'])
  finishSent()
  await new Promise((r) => setTimeout(r, 0))
  expect(order).toEqual(['sent-start', 'sent-end', `settled:${row.conversation.externalId}`])

  events.observe({
    kind: 'turn-ended',
    conversation: { source: 'slack', externalId: row.conversation.externalId },
    worktreeId: 'wt-1',
    paneKey: 'chat:chat-1',
    turnId: 42,
    stopReason: 'success',
    at: 100
  })
  expect(events.replyOrTurnEndPending(row.conversation)).toBe(true)
  events.refused(events.next(1)!.stamp, refusal(400, 'invalid_request'))
  expect([events.replyOrTurnEndPending(row.conversation), order.at(-1)]).toEqual([
    false,
    `settled:${row.conversation.externalId}`
  ])

  order.length = 0
  events.useCloudFeatures(new Set())
  events.resetLive()
  const drain = events.drainReplies()
  await new Promise((r) => setTimeout(r, 0))
  expect(order).toEqual(['sent-start'])
  finishSent()
  await drain
  expect(order).toEqual(['sent-start', 'sent-end', `settled:${row.conversation.externalId}`])
  events.clear()
})

it('retains sentPending on failed/null journal.sent across /events and /replies, settles cards, and retries sent without resending', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-reply-sent-fail-'))
  dirs.push(dir)
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  let [journalOpen, failSent, sentCalls, posts, rows] = [true, true, 0, 0, [row]]
  const settled: string[] = []
  const rowOf = (id: string) => ({
    ...row,
    deliveryId: id,
    fill: { ...row.fill!, answerDeliveryId: id }
  })
  const events = new ConnectorTurnEvents(dir, 'ada', undefined, {
    journal: () =>
      journalOpen
        ? {
            read: async () => rows,
            readOwed: async (_a, after) => (after === null ? rows : []),
            fillOutcomes: async () => false,
            sent: async (keys) => {
              sentCalls += 1
              if (failSent) {
                throw new Error('sqlite busy')
              }
              const done = new Set(keys.map((k) => k.deliveryId))
              rows = rows.filter((r) => !done.has(r.deliveryId))
            }
          }
        : null,
    onOwed: () => {},
    onRepliesSettled: (id) => settled.push(id ?? ''),
    post: async () => ((posts += 1), { ok: true, value: {} }),
    hostName: () => 'laptop'
  })
  try {
    // 1. /events: journal.sent throws -> stays excluded, settles, retries sent without resending.
    events.useCloudFeatures(new Set([CONNECTOR_REPLIES_OUTBOX_FEATURE]))
    events.useReplyFlush(() => {})
    await events.drainReplies()
    events.accepted(events.next(1)!.stamp)
    await new Promise((r) => setTimeout(r, 0))
    expect([events.setAsideReplyIds(), settled, sentCalls]).toEqual([
      ['d1'],
      [row.conversation.externalId],
      1
    ])
    failSent = false
    await events.drainReplies()
    expect([events.next(1), events.setAsideReplyIds(), sentCalls, rows.length]).toEqual([
      null,
      [],
      2,
      0
    ])

    // 2. /events: null journal during accepted() tracks sentPending and settles without resending.
    rows = [rowOf('d2')]
    settled.length = 0
    await events.drainReplies()
    journalOpen = false
    events.accepted(events.next(1)!.stamp)
    await new Promise((r) => setTimeout(r, 0))
    expect([events.setAsideReplyIds(), settled]).toEqual([['d2'], [row.conversation.externalId]])
    journalOpen = true
    await events.drainReplies()
    expect([events.next(1), events.setAsideReplyIds(), rows.length]).toEqual([null, [], 0])

    // 3. /replies: journal.sent throws after post -> settles and retries sent without re-posting.
    rows = [rowOf('d3')]
    settled.length = 0
    failSent = true
    events.useCloudFeatures(new Set())
    events.resetLive()
    await events.drainReplies()
    expect([posts, events.setAsideReplyIds(), settled]).toEqual([
      1,
      ['d3'],
      [row.conversation.externalId]
    ])
    failSent = false
    await events.drainReplies()
    expect([posts, events.setAsideReplyIds(), rows.length]).toEqual([1, [], 0])
  } finally {
    events.clear()
    warn.mockRestore()
  }
})
