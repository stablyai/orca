import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { CONNECTOR_REPLIES_OUTBOX_FEATURE } from '../../shared/connectors/connector-cloud-contract'
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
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
