import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { CONNECTOR_REPLIES_OUTBOX_FEATURE } from '../../shared/connectors/connector-cloud-contract'
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import { isOwnerSlackDmLink } from '../external-conversations/external-conversation-types'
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

it('preserves full file:// paths on owner DM and DM-thread outbox replies while redacting non-owner DMs and channels', async () => {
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
      deliveryId: 'owner-dm-thread',
      conversation: { source: 'slack', externalId: 'T0TEAM:D0OWNER:1712.1:U0BOT' },
      ownerAsked: true,
      fill: { outcome: 'answered', answerDeliveryId: 'owner-dm-thread', prose, filledAt: 1 }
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
    'owner-dm-thread': 'Edit `/Users/stometa/.openviking/server/ov.conf`.',
    'other-dm': 'Edit ov.conf.',
    'owner-channel': 'Edit ov.conf.'
  })
})

it('proves owner DM recipient from link/delivery identity and rejects owner-typed turns in another user DM', () => {
  const dmLink = { source: 'slack' as const, externalId: 'T1:D1:D1:UBOT' }
  const dmThreadLink = { source: 'slack' as const, externalId: 'T1:D1:1712.1:UBOT' }
  const localOwnerOpener = {
    itemId: 'u1',
    revision: 1,
    sequence: 1,
    observedAt: 1,
    body: {
      kind: 'message' as const,
      role: 'user' as const,
      blocks: [{ type: 'text' as const, text: 'hi' }],
      typedBy: { by: 'host' as const }
    }
  }
  // Member's DM with owner typing locally in Orca must NOT preserve local paths.
  expect(
    isOwnerSlackDmLink({ ...dmLink, opener: { role: 'member', dm: true } }, localOwnerOpener)
  ).toBe(false)
  // Shared bot-chat DM link with no opener metadata and a local turn must fail closed.
  expect(isOwnerSlackDmLink(dmLink, localOwnerOpener)).toBe(false)
  // Verified owner DM (top-level and DM thread) passes.
  expect(
    isOwnerSlackDmLink({ ...dmLink, opener: { role: 'owner', dm: true } }, localOwnerOpener)
  ).toBe(true)
  expect(
    isOwnerSlackDmLink({ ...dmThreadLink, opener: { role: 'owner', dm: true } }, localOwnerOpener)
  ).toBe(true)
  // Shared bot-chat DM opened by an owner connector delivery for this exact DM passes.
  expect(
    isOwnerSlackDmLink(dmLink, {
      ...localOwnerOpener,
      body: {
        kind: 'message',
        role: 'user',
        origin: 'connector',
        blocks: [{ type: 'text', text: 'hi' }],
        asker: {
          source: 'slack',
          userId: 'U_OWNER',
          name: 'Owner',
          role: 'owner',
          place: { kind: 'direct_message', id: 'D1' }
        },
        connectorDelivery: { account: 'a', conversation: dmLink, deliveryId: 'd1' }
      }
    })
  ).toBe(true)
})

it('preserves owner-DM path status on pending turn-ended events across an outbox restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-turn-end-owner-dm-'))
  dirs.push(dir)
  const dm = { source: 'slack' as const, externalId: 'T0TEAM:D0OWNER:D0OWNER:U0BOT' }
  const first = new ConnectorTurnEvents(dir, 'ada')
  first.observe({
    kind: 'turn-ended',
    conversation: dm,
    worktreeId: 'folder:bot',
    paneKey: 'chat:1',
    turnId: 10,
    at: 20,
    stopReason: 'success',
    lastAssistantMessage: 'Edit [ov.conf](file:///Users/stometa/.openviking/server/ov.conf).',
    ownerDm: true
  })
  await ConnectorTurnEvents.settled()

  const reloaded = new ConnectorTurnEvents(dir, 'ada')
  const batch = reloaded.next(1)?.batch ?? []
  reloaded.clear()
  expect(batch).toMatchObject([
    {
      kind: 'turn-ended',
      lastAssistantMessage: 'Edit `/Users/stometa/.openviking/server/ov.conf`.'
    }
  ])
  expect(batch[0]).not.toHaveProperty('ownerDm')
})
