// Whom a turn's interim reply is credited to.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import {
  APP_SCOUT,
  cleanupTopicHarness,
  type TopicHarnessTracker
} from './__tests__/lark-topic-test-harness'
import { createTurnWorld } from './__tests__/lark-turn-world'
import { larkReplyAccount } from './lark-message-text'
import {
  asLarkAsker,
  larkRequests,
  noteLarkRequest,
  noteLarkTurn,
  sendOwnLarkAnswer
} from './lark-own-answers'
import { LarkRestClient } from './lark-rest-client'

const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')
const EXT = 'cli_a1b2c3d4e5f60001:omt_alpha'
const FULL = 'cli_a1b2c3d4e5f60001:omt_full'
type World = Awaited<ReturnType<typeof createTurnWorld>>

const requestsOf = (externalId: string, turnStartedAt: number) =>
  larkRequests(
    {
      conversation: { source: 'lark', externalId },
      fill: { answerDeliveryId: 'post:1', turnStartedAt }
    },
    ['post:1']
  )

/** Who another assistant hears asking in this message of ours. */
async function askerOf(messageId: string, people: Record<string, object[]>) {
  const event = {
    appId: APP_SCOUT,
    messageId,
    chatId: 'oc_topic_grp',
    chatType: 'group',
    msgType: 'text',
    content: '{}',
    senderOpenId: 'ou_bot',
    senderType: 'bot',
    mentions: []
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only getMessage is called
  const client = { getMessage: async (id: string) => people[id] } as never
  return (await asLarkAsker(event, client)).writtenFor
}

it('credits an interim reply to everyone in its turn, also under a new date, and not to the next', () => {
  noteLarkTurn(EXT, 1, ['om_1'])
  noteLarkRequest(EXT, 'om_2')
  noteLarkTurn(EXT, 7, ['om_1'])
  expect(requestsOf(EXT, 7)).toEqual(['om_1', 'om_2'])
  noteLarkTurn(EXT, 9, ['om_2'])
  expect(requestsOf(EXT, 9)).toEqual(['om_2'])
  expect(requestsOf(EXT, 12)).toEqual([])
})

it('credits one person for ten requests, and nobody past that, though all lead back to one', async () => {
  const people = { om_ask: [{ senderType: 'user', senderId: 'ou_ada' }] }
  const reply = { appId: APP_SCOUT, botName: 'Scout' }
  const handedOn = Array.from({ length: 12 }, (_, i) => `om_handed_${i}`)
  for (const id of handedOn) {
    await sendOwnLarkAnswer({ ...reply, requests: ['om_ask'] }, async () => id)
  }
  const [first, ...later] = handedOn
  const credit = async (at: number, sentId: string) => {
    await sendOwnLarkAnswer({ ...reply, requests: requestsOf(FULL, at) }, async () => sentId)
    return askerOf(sentId, people)
  }
  noteLarkTurn(FULL, 1, [first!])
  later.slice(0, 9).forEach((id) => noteLarkRequest(FULL, id))
  expect(requestsOf(FULL, 1)).toEqual(handedOn.slice(0, 10))
  expect(await credit(1, 'om_ten')).toMatchObject({ openId: 'ou_ada' })
  for (const [i, id] of later.slice(9).entries()) {
    noteLarkRequest(FULL, id)
    expect(await credit(1, `om_past_${i}`)).toBeUndefined()
  }
  // Told again under a new date, it is still past the limit.
  noteLarkTurn(FULL, 2, [first!])
  expect(await credit(2, 'om_past_again')).toBeUndefined()
})

describe('whom an interim reply is credited to', () => {
  const tracker: TopicHarnessTracker = { dirs: [], servers: [], services: [] }
  let previousSecretStore: PropertyDescriptor | undefined
  let world: World
  let names = 0

  beforeEach(async () => {
    previousSecretStore = Object.getOwnPropertyDescriptor(globalThis, SECRET_STORE_SLOT)
    const unused = () => {
      throw new Error('unused')
    }
    setSecretStore({
      isEncryptionAvailable: () => false,
      describeProtectionGap: () => null,
      encryptString: unused,
      decryptString: unused
    })
    world = await createTurnWorld(tracker)
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    await cleanupTopicHarness(tracker)
    Object.defineProperty(
      globalThis,
      SECRET_STORE_SLOT,
      previousSecretStore ?? { value: undefined, writable: true, configurable: true }
    )
  })

  /** A topic with turn 1 running for its first message. */
  async function asked(first = 'om_a') {
    const t = world.topic(`own${++names}`)
    const credited = (at: number) => requestsOf(t.externalId, at)
    await t.send(first)
    t.start(1, [first])
    await world.settle()
    return { ...t, credited }
  }

  it('is everyone in the running turn, and stays so once it ended', async () => {
    const t = await asked()
    await t.send('om_b')
    expect(t.credited(1)).toEqual(['om_a', 'om_b'])
    t.ended(1, { answers: ['om_a'] })
    await world.settle()
    expect(t.credited(1)).toEqual(['om_a', 'om_b'])
  })

  it('names no one for a message that joined a continued turn, though its cards lag behind', async () => {
    const t = await asked()
    const release: (() => void)[] = []
    const reply = LarkRestClient.prototype.replyMessage
    vi.spyOn(LarkRestClient.prototype, 'replyMessage').mockImplementation(async function (
      this: LarkRestClient,
      input
    ) {
      if (JSON.stringify(input.content).includes('Which colour')) {
        await new Promise<void>((resolve) => release.push(resolve))
      }
      return reply.call(this, input)
    })
    t.pause(['om_a'])
    t.ended(1, { answers: ['om_a'], paused: true })
    t.ask('p_1')
    await vi.waitFor(() => expect(release).toHaveLength(1))
    t.start(2, ['om_a'])
    t.step(2, 'Reading on')
    t.ask('p_2')
    await t.send('om_b')
    release[0]!()
    await vi.waitFor(() => expect(release).toHaveLength(2))
    await world.outbox.journal.enqueueFilled!({
      account: larkReplyAccount(APP_SCOUT),
      deliveryId: 'post:interim',
      conversation: { source: 'lark', externalId: t.externalId },
      sessionId: 's',
      prose: 'Interim words',
      filledAt: 1,
      turnStartedAt: 2
    })
    world.wake()
    const sent = await vi.waitFor(() => {
      const op = t.ops().find((o) => o.content?.includes('Interim words'))
      expect(op).toBeDefined()
      return op!
    })
    const people = {
      om_a: [{ senderType: 'user', senderId: 'ou_ada' }],
      om_b: [{ senderType: 'user', senderId: 'ou_sam' }]
    }
    expect(await askerOf(sent.messageId!, people)).toBeUndefined()
    expect(t.credited(2)).toEqual(['om_a', 'om_b'])
    release[1]!()
  })

  it('keeps those who joined under the turn’s new date, and both dates have who joins later', async () => {
    const t = await asked()
    await t.send('om_b')
    t.start(5, ['om_a'])
    await world.settle()
    expect(t.credited(5)).toEqual(['om_a', 'om_b'])
    await t.send('om_c')
    expect(t.credited(1)).toEqual(['om_a', 'om_b', 'om_c'])
    expect(t.credited(5)).toEqual(['om_a', 'om_b', 'om_c'])
  })

  it('names no one for a turn whose first message was recalled, nor for two people', async () => {
    const t = await asked()
    await t.send('om_b')
    const people: Parameters<typeof askerOf>[1] = {
      om_a: [{ senderType: 'user', senderId: 'ou_ada', deleted: true }],
      om_b: [{ senderType: 'user', senderId: 'ou_sam' }]
    }
    const credit = async (messageId: string) => {
      const answer = { appId: APP_SCOUT, botName: 'Scout', requests: t.credited(1) }
      await sendOwnLarkAnswer(answer, async () => messageId)
      return askerOf(messageId, people)
    }
    expect(await credit('om_reply_1')).toBeUndefined()
    people.om_a = [{ senderType: 'user', senderId: 'ou_ada' }]
    expect(await credit('om_reply_2')).toBeUndefined()
    people.om_a = [{ senderType: 'user', senderId: 'ou_sam' }]
    expect(await credit('om_reply_3')).toMatchObject({ openId: 'ou_sam' })
  })

  it('is nobody for a turn typed in Orca, also once a message joined it', async () => {
    const t = world.topic(`own${++names}`)
    t.start(1, [])
    await world.settle()
    await t.send('om_b')
    expect(requestsOf(t.externalId, 1)).toEqual([])
    t.ended(1, { answers: ['om_b'] })
    t.start(2, ['om_c'])
    await world.settle()
    expect(requestsOf(t.externalId, 1)).toEqual([])
    expect(requestsOf(t.externalId, 2)).toEqual(['om_c'])
  })

  it('keeps two chats of one app apart', async () => {
    const [one, two] = [await asked(), await asked('om_z')]
    await two.send('om_b')
    two.ended(1, { answers: ['om_z', 'om_b'] })
    await world.settle()
    await one.send('om_c')
    expect(one.credited(1)).toEqual(['om_a', 'om_c'])
    expect(two.credited(1)).toEqual(['om_z', 'om_b'])
  })

  it('goes on through a new watch, and is nobody for a turn this Orca never saw start', async () => {
    const t = await asked()
    world.rewatch([t.running()])
    await t.send('om_b')
    await world.settle()
    expect(t.credited(1)).toEqual(['om_a', 'om_b'])
    const fresh = world.topic(`own${++names}`)
    await world.restart([{ externalId: fresh.externalId, turnId: 1, answers: ['om_a'] }])
    await world.settle()
    expect(requestsOf(fresh.externalId, 1)).toEqual([])
  })
})
