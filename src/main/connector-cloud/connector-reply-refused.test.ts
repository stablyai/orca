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

it('preserves full file:// paths on owner DM outbox replies while redacting non-owner DMs and channels', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-reply-owner-dm-'))
  dirs.push(dir)
  const prose = 'Edit [ov.conf](file:///Users/stometa/.openviking/server/ov.conf).'
  const rows: JournalConnectorReplyRow[] = [
    {
      ...row,
      deliveryId: 'owner-dm',
      conversation: { source: 'slack', externalId: 'T0TEAM:D0OWNER:D0OWNER:U0BOT' },
      ownerAsked: true,
      fill: { outcome: 'answered', answerDeliveryId: 'owner-dm', prose, filledAt: 1 }
    },
    {
      ...row,
      deliveryId: 'other-dm',
      conversation: { source: 'slack', externalId: 'T0TEAM:D0OTHER:D0OTHER:U0BOT' },
      fill: { outcome: 'answered', answerDeliveryId: 'other-dm', prose, filledAt: 1 }
    },
    {
      ...row,
      deliveryId: 'owner-channel',
      ownerAsked: true,
      fill: { outcome: 'answered', answerDeliveryId: 'owner-channel', prose, filledAt: 1 }
    }
  ]
  const events = new ConnectorTurnEvents(dir, 'ada', undefined, {
    journal: () => ({
      read: async () => rows,
      readOwed: async (_account, after) => (after === null ? rows : []),
      fillOutcomes: async () => false,
      sent: async () => {}
    }),
    onOwed: () => {},
    post: async () => ({ ok: true, value: {} }),
    hostName: () => 'laptop'
  })
  events.useCloudFeatures(new Set([CONNECTOR_REPLIES_OUTBOX_FEATURE]))
  events.useReplyFlush(() => {})
  await events.drainReplies()
  const batch = events.next(1)?.batch ?? []
  const byId = Object.fromEntries(
    batch
      .filter((event) => event.kind === 'reply')
      .map((event) => [event.answerDeliveryId, event.prose])
  )
  events.clear()
  expect(byId).toEqual({
    'owner-dm': 'Edit `/Users/stometa/.openviking/server/ov.conf`.',
    'other-dm': 'Edit ov.conf.',
    'owner-channel': 'Edit ov.conf.'
  })
})
