import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { CONNECTOR_REPLIES_OUTBOX_FEATURE } from '../../shared/connectors/connector-cloud-contract'
import { CONNECTOR_CLOUD_ITEM_LINKS_FEATURE } from '../../shared/connector-cloud-features'
import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import { ConnectorTurnEvents } from './connector-turn-events'

const dirs: string[] = []
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })))

const PROSE =
  'The fix, [Bots say "item N" in Slack posts](item:737), waits on [Old work](item:9999).'

const row: JournalConnectorReplyRow = {
  account: 'ada',
  deliveryId: 'd1',
  conversation: { source: 'slack', externalId: 'T0TEAM:C0CHANNEL:1.0:U0BOT' },
  sessionId: 'chat-1',
  epoch: 'e',
  messageId: 'm1',
  queued: false,
  fill: { outcome: 'answered', answerDeliveryId: 'd1', prose: PROSE, filledAt: 1 }
}

/** The prose of the reply event the cloud gets, from a computer whose only item is 737. */
async function sentProse(features: string[]): Promise<string | undefined> {
  const dir = mkdtempSync(join(tmpdir(), 'orca-item-links-'))
  dirs.push(dir)
  const events = new ConnectorTurnEvents(dir, 'ada', undefined, {
    journal: () => ({
      read: async () => [row],
      readOwed: async (_account, after) => (after === null ? [row] : []),
      fillOutcomes: async () => false,
      sent: async () => {}
    }),
    onOwed: () => {},
    post: async () => ({ ok: true, value: {} }),
    hostName: () => 'laptop',
    botItemKnown: (number) => number === 737
  })
  events.useCloudFeatures(new Set([CONNECTOR_REPLIES_OUTBOX_FEATURE, ...features]))
  events.useReplyFlush(() => {})
  await events.drainReplies()
  const [event] = events.next(1)?.batch ?? []
  events.clear()
  return event?.kind === 'reply' ? event.prose : undefined
}

it('keeps a link to an item this computer has for a cloud that signs it, and sends any other as its words', async () => {
  expect(await sentProse([CONNECTOR_CLOUD_ITEM_LINKS_FEATURE])).toBe(
    'The fix, [Bots say "item N" in Slack posts](item:737), waits on Old work.'
  )
  expect(await sentProse([])).toBe('The fix, Bots say "item N" in Slack posts, waits on Old work.')
})
