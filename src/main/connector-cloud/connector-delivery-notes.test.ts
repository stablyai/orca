import { describe, expect, it } from 'vitest'
import { connectorDeliveryUnits, dispatchBatch } from './connector-delivery-batches'
import { BARE_MENTION_NOTE, MENTIONED_NOTE } from './connector-delivery-notes'
import { fakeMachine, fakeSeam } from './fake-connector-seam.test-fixture'

const THREAD = 'T1:C1:1800000000.000100'
const conversation = { source: 'slack', externalId: `${THREAD}:U0BOT` }
const TEXT = 'can you check the build?'
const asker = {
  userId: 'U1',
  role: 'member',
  place: { kind: 'public_channel', id: 'C1' },
  text: TEXT,
  context: [],
  messageRef: `slack:${THREAD}:1800000000.000200`
}
const base = { expiresAt: 1_900_000_000_000, conversation, asker }
const send = (deliveryId: string, extra: Record<string, unknown> = {}) => ({
  ...base,
  kind: 'send',
  deliveryId,
  text: TEXT,
  ...extra
})
const start = (extra: Record<string, unknown>) => ({
  ...base,
  kind: 'start',
  deliveryId: 's1',
  agent: 'claude',
  placeId: Buffer.from(JSON.stringify(['bot', 'bot1'])).toString('base64url'),
  prompt: TEXT,
  ...extra
})

/** Runs a poll's deliveries as the client does and returns the seam that took them. */
function deliver(...raws: unknown[]) {
  const fake = fakeSeam()
  for (const unit of connectorDeliveryUnits(raws, () => false)) {
    if ('batch' in unit) {
      dispatchBatch(
        fake.seam,
        fakeMachine(() => null).conversationHost(),
        { runTrigger: async () => false },
        unit.batch,
        () => 60_000
      )
    }
  }
  return fake.calls
}

const withNote = (note: unknown) => [
  expect.anything(),
  expect.anything(),
  expect.any(String),
  expect.objectContaining({ note })
]
const NO_NOTE = [
  expect.anything(),
  expect.anything(),
  expect.any(String),
  expect.not.objectContaining({ note: expect.anything() })
]

describe('delivery notes', () => {
  // The cloud drops the bot's own @mention from the text, so in a thread several bots follow,
  // the flag is the only sign a follow-up was addressed to this bot.
  it('tells the agent a follow-up @mentioned it', () => {
    expect(deliver(send('d1', { mentioned: true })).send).toHaveBeenCalledWith(
      ...withNote(MENTIONED_NOTE)
    )
    expect(deliver(send('d1')).send).toHaveBeenCalledWith(...NO_NOTE)
  })

  it('tells the agent when a message that waited with the first @mentioned it', () => {
    const calls = deliver(send('d1'), send('d2', { mentioned: true }))
    expect(calls.send).toHaveBeenCalledOnce()
    expect(calls.send).toHaveBeenCalledWith(...withNote(MENTIONED_NOTE))
  })

  // As for a thread's mute, another app's or a relaying bot's mention is not addressed by a person,
  // so two bots mentioning each other are not told to answer.
  it("adds no mention note for another app or a bot posting on someone's behalf", () => {
    for (const relayed of [{ app: true }, { via: { userId: 'U0OTHER', name: 'Other bot' } }]) {
      const mention = { mentioned: true, asker: { ...asker, ...relayed } }
      expect(deliver(send('d1', mention)).send).toHaveBeenCalledWith(...NO_NOTE)
    }
  })

  it('keeps a bare mention to its own note', () => {
    expect(deliver(send('d1', { mentioned: true, bareMention: true })).send).toHaveBeenCalledWith(
      ...withNote(BARE_MENTION_NOTE)
    )
  })

  it('tells a started agent it was @mentioned, then where its thread is', () => {
    expect(deliver(start({ mentioned: true })).start).toHaveBeenCalledWith(
      ...withNote(
        expect.stringMatching(/^They @mentioned you\b[^]*\n\nThey wrote this in a thread/)
      )
    )
    expect(deliver(start({ mentioned: false })).start).toHaveBeenCalledWith(
      ...withNote(expect.stringMatching(/^They wrote this in a thread/))
    )
  })
})
