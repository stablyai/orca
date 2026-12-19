import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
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
        await new Promise<void>((resolve) => {
          finishSent = resolve
        })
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

  const head = events.next(1)!
  events.accepted(head.stamp)
  expect(events.replyOrTurnEndPending(row.conversation)).toBe(false)
  await Promise.resolve()
  // Notified strictly after journal.sent commits, not before.
  expect(order).toEqual(['sent-start'])
  finishSent()
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(order).toEqual(['sent-start', 'sent-end', `settled:${row.conversation.externalId}`])

  // Dropped Slack turn-ended also fires onRepliesSettled so deferred cards are never stranded.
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
  const endHead = events.next(1)!
  events.refused(endHead.stamp, refusal(400, 'invalid_request'))
  expect(events.replyOrTurnEndPending(row.conversation)).toBe(false)
  expect(order.at(-1)).toBe(`settled:${row.conversation.externalId}`)

  // Kill-switch /replies path also fires onRepliesSettled strictly after journal.sent commits.
  order.length = 0
  events.useCloudFeatures(new Set())
  events.resetLive()
  const drain = events.drainReplies()
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(order).toEqual(['sent-start'])
  finishSent()
  await drain
  expect(order).toEqual(['sent-start', 'sent-end', `settled:${row.conversation.externalId}`])
  events.clear()
})
