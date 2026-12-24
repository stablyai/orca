// Whom a turn's interim reply is credited to: the wrong person is never one of them.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import {
  APP_SCOUT,
  cleanupTopicHarness,
  type TopicHarnessTracker
} from './__tests__/lark-topic-test-harness'
import { createTurnWorld } from './__tests__/lark-turn-world'
import { larkReplyAccount } from './lark-message-text'
import { asLarkAsker, larkRequests, sendOwnLarkAnswer } from './lark-own-answers'
import { LarkRestClient } from './lark-rest-client'

const SECRET_STORE_SLOT = Symbol.for('orca.host.secretStore')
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

  /** Holds the chat's word that it took the next message, though it has it. */
  function holdAcceptance() {
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    const send = world.seam.send.bind(world.seam)
    vi.spyOn(world.seam, 'send').mockImplementationOnce(
      async (...args: Parameters<typeof send>) => {
        const taken = await send(...args)
        await held
        return taken
      }
    )
    return release
  }

  it('is its person alone once the turn ended, whoever wrote since', async () => {
    const t = await asked()
    t.ended(1)
    await world.settle()
    await t.send('om_b')
    expect(t.credited(1)).toEqual(['om_a'])
    t.start(2, ['om_b'])
    await t.send('om_c')
    await world.settle()
    expect(t.credited(1)).toEqual(['om_a'])
    expect(t.credited(2)).toEqual(['om_b', 'om_c'])
  })

  it('is everyone in the running turn, and stays so once it ended', async () => {
    const t = await asked()
    await t.send('om_b')
    expect(t.credited(1)).toEqual(['om_a', 'om_b'])
    t.ended(1, { answers: ['om_a'] })
    await world.settle()
    expect(t.credited(1)).toEqual(['om_a', 'om_b'])
  })

  it('counts a message the end says joined before the chat said it took it', async () => {
    const t = await asked()
    const release = holdAcceptance()
    const sent = t.send('om_b')
    await world.settle()
    t.ended(1, { answers: ['om_a', 'om_b'] })
    await world.settle()
    expect(t.credited(1)).toEqual(['om_a', 'om_b'])
    release()
    await sent
    expect(t.credited(1)).toEqual(['om_a', 'om_b'])
  })

  it.each([{ answers: [] }, { answers: undefined }, { answers: ['om_other'] }])(
    'is nobody when the end does not tell all it answered: $answers',
    async (end) => {
      const t = await asked()
      t.ended(1, end)
      await world.settle()
      expect(t.credited(1)).toEqual([])
    }
  )

  it('is nobody when the next turn began before the end was told', async () => {
    const t = await asked()
    const release = holdAcceptance()
    const sent = t.send('om_b')
    await world.settle()
    t.start(2, ['om_c'])
    await world.settle()
    release()
    await sent
    expect(t.credited(1)).toEqual([])
    expect(t.credited(2)).toEqual(['om_c', 'om_b'])
    t.ended(1, { answers: ['om_a'] })
    await world.settle()
    expect(t.credited(1)).toEqual([])
  })

  it('counts a message for the turn it joined while that turn’s start still waited', async () => {
    const t = await asked()
    let posted = () => {}
    world.faults.push(new Promise<void>((resolve) => (posted = resolve)))
    t.step(1, 'Reading')
    await world.settle()
    t.ended(1)
    t.start(2, ['om_b'])
    await t.send('om_c')
    posted()
    await vi.waitFor(() => expect(t.credited(2)).toEqual(['om_b', 'om_c']))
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

  it.each([
    { outcome: 'accepted', after: ['om_a', 'om_b'] },
    { outcome: 'unknown', reason: 'writer_failed', after: ['om_a', 'om_b'] },
    { outcome: 'refused', reason: 'disk_full', after: ['om_a'] },
    { outcome: 'fails', after: ['om_a'] }
  ])(
    'counts a message on its way to the turn until it is refused or lost: $outcome',
    async ({ after, ...delivery }) => {
      const t = await asked()
      let arrive = () => {}
      const arrived = new Promise<void>((resolve) => (arrive = resolve))
      const send = vi.spyOn(world.seam, 'send').mockImplementationOnce(async () => {
        await arrived
        if (delivery.outcome === 'fails') {
          throw new Error('lost')
        }
        return delivery
      })
      // Only a message that is taken settles this.
      void t.send('om_b').catch(() => undefined)
      await vi.waitFor(() => expect(send).toHaveBeenCalled())
      expect(t.credited(1)).toEqual(['om_a', 'om_b'])
      arrive()
      await vi.waitFor(() => expect(t.credited(1)).toEqual(after))
    }
  )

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

  it('stays nobody when the turn is told again after an end that was another’s', async () => {
    const t = await asked()
    t.ended(1, { answers: ['om_before'] })
    await world.settle()
    await t.send('om_b')
    t.start(1, ['om_a'])
    t.start(5, ['om_a'])
    await world.settle()
    expect(t.credited(1)).toEqual([])
    expect(t.credited(5)).toEqual([])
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

  it('goes on through a new watch, and is nobody after a sign-out or a restart', async () => {
    const t = await asked()
    world.rewatch([t.running()])
    await t.send('om_b')
    await world.settle()
    expect(t.credited(1)).toEqual(['om_a', 'om_b'])
    world.signOut([t.running()])
    await world.settle()
    expect(t.credited(1)).toEqual([])

    // A turn this Orca never saw start: who joined it before is unknown.
    const fresh = world.topic(`own${++names}`)
    await world.restart([{ externalId: fresh.externalId, turnId: 1, answers: ['om_a'] }])
    await world.settle()
    expect(requestsOf(fresh.externalId, 1)).toEqual([])
    fresh.start(5, ['om_a'])
    await world.settle()
    expect(requestsOf(fresh.externalId, 5)).toEqual([])
    fresh.ended(5)
    await world.settle()
    fresh.start(9, ['om_c'])
    await world.settle()
    expect(requestsOf(fresh.externalId, 9)).toEqual(['om_c'])
  })
})
