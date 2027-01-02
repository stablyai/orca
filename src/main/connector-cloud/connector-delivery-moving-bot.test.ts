import { expect, it, vi } from 'vitest'
import { makeTestBot } from '#shared/bots/core/bot.test-fixture'
import type { ConnectorAck } from '#shared/connectors/connector-cloud-contract'
import { deliveriesToTake } from '../bots/move/bot-move-intake'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { ConnectorDeliveryAcks } from './connector-delivery-acks'
import { fakeMachine, fakeSeam } from './fake-connector-seam.test-fixture'

const message = (deliveryId: string, channel: string, place?: string) => ({
  kind: place ? 'start' : 'send',
  deliveryId,
  expiresAt: 1_900_000_000_000,
  conversation: { source: 'slack', externalId: `T1:${channel}:1800000000.000100:U0BOT` },
  ...(place
    ? {
        agent: 'claude',
        placeId: Buffer.from(JSON.stringify(['bot', place])).toString('base64url'),
        prompt: 'Check the build'
      }
    : { text: 'Check the build' })
})
const declined = (shareId: string, botId: string) => ({
  kind: 'share_declined',
  deliveryId: shareId,
  expiresAt: 1_900_000_000_000,
  conversation: { source: 'orca', externalId: shareId },
  shareId,
  botId,
  accountId: 'grace'
})

/** A poll's deliveries for a computer that Scout is leaving and Wren stays on. */
function setup() {
  const fake = fakeSeam()
  const sent: ConnectorAck[] = []
  const leaving = new Set(['scout'])
  const waiting = new Set<string>()
  const turnsAway = vi.fn(() => true)
  const bots = [makeTestBot({ id: 'scout' }), makeTestBot({ id: 'wren' })]
  // By its channel: the chat host isn't there yet, so only the link says whose chat it is.
  const links = new Map<string, object>([
    ['C1', { sessionId: 'gone', worktreeId: 'none', bot: { kind: 'bot-chat', botId: 'scout' } }],
    ['C2', { sessionId: 'one', worktreeId: 'none', bot: { kind: 'bot', botId: 'wren' } }],
    ['C3', { sessionId: 'plain', worktreeId: 'repo::tree' }]
  ])
  const runtime = {
    parts: {
      bots: {
        records: {
          list: () => bots,
          departures: {
            leaving: () => new Set([...leaving, ...waiting]),
            moving: () => leaving,
            turnsAway
          }
        },
        links,
        getExternalConversationSeam() {
          return {
            linkedChat: ({ externalId }: { externalId: string }) =>
              this.links.get(externalId.split(':')[1]!) ?? null
          }
        }
      }
    }
  }
  const acks = new ConnectorDeliveryAcks({
    seam: fake.seam,
    host: {},
    machine: {
      ...fakeMachine(() => fake),
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: it reads only the bots and the links
      deliveriesToTake: (raws) => deliveriesToTake(runtime as unknown as OrcaRuntimeService, raws)
    },
    send: async (batch) => {
      sent.push(...batch)
      return null
    },
    helloRev: () => 1,
    random: () => 0.5,
    signal: new AbortController().signal
  })
  const taken = () =>
    [...fake.calls.start.mock.calls, ...fake.calls.send.mock.calls].map(([, , id]) => id)
  const poll = (...batch: unknown[]) => acks.deliverAll(batch, () => 60_000, null)
  return { leaving, waiting, turnsAway, acks, poll, taken, sent }
}

// Confirmed here, a message is answered by neither computer.
it('confirms nothing for a bot that is being moved, and takes it when it comes again', async () => {
  const { leaving, turnsAway, acks, poll, taken, sent } = setup()
  const batch = [
    message('first', 'C9', 'scout'),
    // Its start made no chat yet.
    message('follow-up', 'C9'),
    message('linked', 'C1'),
    declined('share', 'scout'),
    message('other', 'C8', 'wren'),
    message('other-follow-up', 'C8'),
    message('other-linked', 'C2'),
    declined('other-share', 'wren')
  ]
  poll(...batch)
  poll(...batch)
  await vi.waitFor(() => expect(acks.settled).toBe(true))
  const confirmed = () => [...new Set(sent.map(({ deliveryId }) => deliveryId))].sort()
  const others = ['other', 'other-follow-up', 'other-linked', 'other-share']
  expect(confirmed()).toEqual(others)
  expect(new Set(turnsAway.mock.calls.map(([id]: unknown[]) => id))).toEqual(new Set(['scout']))

  leaving.clear()
  // The cloud hands out again what is not confirmed.
  poll(...batch.slice(0, 4))
  await vi.waitFor(() => expect(acks.settled).toBe(true))
  expect(confirmed()).toEqual(['first', 'follow-up', 'linked', ...others, 'share'])
  // The follow-up goes in the turn of its start.
  expect(taken().sort()).toEqual(['first', 'linked', 'other', 'other-linked'])
  acks.stop()
})

// Held, pull request events would keep every bot from ever moving.
it('takes what is for no bot, and ends no move for it', async () => {
  const { turnsAway, acks, poll, sent } = setup()
  poll(
    { ...message('start', 'C6', 'wren'), placeId: 'no-bot' },
    message('follow-up', 'C6'),
    message('linked', 'C3'),
    {
      ...message('pull-request', 'C5'),
      kind: 'pr_event',
      event: {
        key: 'one',
        type: 'check_failed',
        ref: 'github:1:2:3',
        repo: { id: '2', fullName: 'acme/shop' },
        number: 3,
        headRef: 'fix',
        headSha: 'abc',
        occurredAt: 1
      }
    }
  )
  await vi.waitFor(() => expect(acks.settled).toBe(true))
  const confirmed = new Set(sent.map(({ deliveryId }) => deliveryId))
  expect(confirmed).toEqual(new Set(['start', 'follow-up', 'linked', 'pull-request']))
  expect(turnsAway).not.toHaveBeenCalled()
  acks.stop()
})

it('leaves one that does not say whose it is while a bot is being moved', async () => {
  const { turnsAway, acks, poll, sent } = setup()
  poll(message('unknown', 'C7'), { deliveryId: 'from-a-newer-cloud' })
  await new Promise((resolve) => setImmediate(resolve))
  expect([sent, turnsAway.mock.calls.length]).toEqual([[], 2])
  acks.stop()
})

// Taken for its old owner, an answer would change the bot's work after somebody else was signed in.
it('confirms nothing for a bot that waits for its new owner, and holds up no other chat', async () => {
  const { leaving, waiting, acks, poll, sent } = setup()
  leaving.clear()
  waiting.add('scout')
  poll(message('first', 'C9', 'scout'), message('linked', 'C1'), declined('share', 'scout'))
  poll(message('unknown', 'C7'), message('other', 'C8', 'wren'))
  await vi.waitFor(() => expect(acks.settled).toBe(true))
  const confirmed = new Set(sent.map(({ deliveryId }) => deliveryId))
  expect(['first', 'linked', 'share'].filter((id) => confirmed.has(id))).toEqual([])
  expect([confirmed.has('unknown'), confirmed.has('other')]).toEqual([true, true])
  acks.stop()
})
