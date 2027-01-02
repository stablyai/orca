import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { CONNECTOR_PATHS } from '#shared/connectors/connector-cloud-contract'
import type { Delivery } from '../../external-conversations/external-conversation-types'
import {
  base,
  conversation,
  pollClientHarness,
  SERVER_NOW,
  settle
} from './connector-poll-client.test-fixture'
import { ConnectorCloud } from '../connector-cloud'
import { missesFirstAnswer } from '../connector-first-answer'
import { FAKE_BOT, fakeMachine, fakeSeam } from '../fake-connector-seam.test-fixture'

const h = pollClientHarness()
const { startClient, poll } = h

describe('ConnectorPollClient', () => {
  it('hears what the cloud offers by the time it said hello again', async () => {
    const { client } = startClient()
    await settle()
    h.fake.features = ['slack.ownerSignIn']
    const asked = client.sayAgain().then(() => client.cloudFeatures?.has('slack.ownerSignIn'))
    await settle(1_000)
    await expect(asked).resolves.toBe(true)
    // It couldn't be asked: what it offered before says nothing now.
    h.fake.online = false
    const unasked = client.sayAgain()
    await settle(12_000)
    await expect(unasked).resolves.toBe(false)
    client.stop()
  })

  it("says it can work under a bot's own name, and does so only once the cloud offers that", async () => {
    const { client } = startClient()
    await settle()
    expect(h.fake.hellos[0]).toMatchObject({ features: expect.arrayContaining(['bots.ownName']) })
    expect(client.cloudFeatures?.has('bots.ownName')).not.toBe(true)
    h.fake.features = ['bots.ownName']
    void client.sayAgain()
    await settle(1_000)
    expect(client.cloudFeatures?.has('bots.ownName')).toBe(true)
    client.stop()
  })

  it('ends the wait a dropped connection left, only for somebody who waits', async () => {
    const { client } = startClient()
    await settle()
    // The held poll drops, and its first retry waits up to 20 seconds.
    h.fake.answerPoll({ status: 409, body: { error: 'hello_required' } })
    await settle(100)
    expect(client.hasActiveHello()).toBe(false)
    void client.helloTaken()
    await settle(1_000)
    expect(client.hasActiveHello()).toBe(false)
    void client.helloTaken(true)
    await settle(1_000)
    expect(client.hasActiveHello()).toBe(true)
    // The same when the network went, and hellos failed meanwhile.
    h.fake.answerPoll({ status: 409, body: { error: 'hello_required' } })
    h.fake.online = false
    await settle(60_000)
    expect(client.hasActiveHello()).toBe(false)
    h.fake.online = true
    void client.helloTaken(true)
    await settle(1_000)
    expect(client.hasActiveHello()).toBe(true)
    client.stop()
  })

  it('says a share only once saved, and holds only what the cloud names, else what it took', async () => {
    const { client, machine } = startClient()
    h.fake.features = ['bots.shares']
    await settle()
    const share = (shareId: string) => {
      machine.botList = [{ ...FAKE_BOT, sharedWith: [{ shareId, email: 'dora@example.com' }] }]
      client.sayChanged()
    }
    const saved = Promise.withResolvers<void>()
    machine.sharesSaved = () => saved.promise
    const answered = vi.fn()
    void client.sharesHeld(['s1']).then(answered)
    share('s1')
    await settle(1_000)
    expect(JSON.stringify(h.fake.hellos)).not.toContain('s1')
    expect(answered).not.toHaveBeenCalled()
    saved.resolve()
    await settle(1_000)
    // An older cloud names none: taking the hello stands for it.
    expect(answered).toHaveBeenCalledWith(['s1'])

    // Kept for another computer: taken, but not held.
    h.fake.sharesHeld = []
    share('s2')
    const refused = client.sharesHeld(['s2'])
    await settle(1_000)
    await expect(refused).resolves.toEqual([])
    // The other computer let it go: the next press asks again, though the same is said.
    h.fake.sharesHeld = ['s2']
    const resent = client.sharesHeld(['s2'])
    await settle(1_000)
    await expect(resent).resolves.toEqual(['s2'])
    // A cloud from before shares took the hello and dropped them.
    h.fake.sharesHeld = undefined
    h.fake.features = undefined
    share('s4')
    const dropped = client.sharesHeld(['s4'])
    await settle(1_000)
    await expect(dropped).resolves.toEqual([])
    // Never listed: no wait outlives the press.
    const late = client.sharesHeld(['s3'])
    await settle(6_000)
    await expect(late).resolves.toEqual([])
    client.stop()
  })

  it.each([
    [426, 'client_too_old'],
    [403, 'host_proof_required']
  ])('expects no first answer once the cloud stopped it for good: %i %s', async (status, error) => {
    const seam = fakeSeam()
    let isRefused = true
    const cloud = new ConnectorCloud({
      userDataPath: h.userDataPath,
      machine: fakeMachine(() => seam),
      origin: h.fake.origin,
      account: () => 'ada',
      isFenced: () => false,
      mintFor: (account) => h.fake.mintFor(account),
      fetchImpl: async (input, init) =>
        isRefused && String(input).endsWith(CONNECTOR_PATHS.hello)
          ? Response.json({ error }, { status })
          : h.fake.fetch(input, init)
    })
    cloud.connect()
    expect(cloud.awaitsFirstAnswer()).toBe(true)
    await settle(1_000)
    expect(cloud.cloudFeatures()).toBeNull()
    expect(cloud.awaitsFirstAnswer()).toBe(false)
    // A new sign-in starts a client that asks again.
    isRefused = false
    cloud.accountChanged()
    expect(cloud.awaitsFirstAnswer()).toBe(true)
    await settle(1_000)
    expect(cloud.cloudFeatures()).not.toBeNull()
    expect(cloud.awaitsFirstAnswer()).toBe(false)
    cloud.signOutStarted()
  })

  it('takes no first answer that comes after the five seconds', async () => {
    const missedWith = async (answerAt: number) => {
      const startedAt = performance.now()
      let looks = 0
      const missed = missesFirstAnswer({
        awaitsFirstAnswer: () => {
          // The first look is slow, so the later ones don't fall on the limit by themselves.
          if (looks++ === 0) {
            vi.advanceTimersByTime(30)
          }
          return performance.now() - startedAt < answerAt
        }
      }).then((value) => [value, performance.now() - startedAt])
      await vi.advanceTimersByTimeAsync(6_000)
      return missed
    }
    expect(await missedWith(5_010)).toEqual([true, 5_000])
    expect(await missedWith(4_990)).toEqual([false, 5_000])
  })

  describe('a call that moved a bot here', () => {
    const MOVED = { status: 200, body: {}, headers: { 'x-orca-bot-moved': '1' } }
    const slackOf = (bot: string) => `/v1/connector/bots/${bot}/slack`
    const start = async (markHellos = false) => {
      const seam = fakeSeam()
      const state = { account: 'ada' }
      h.fake.signedIn.add('grace')
      const cloud = new ConnectorCloud({
        userDataPath: h.userDataPath,
        machine: fakeMachine(() => seam),
        origin: h.fake.origin,
        account: () => state.account,
        isFenced: () => false,
        mintFor: (account) => h.fake.mintFor(account),
        fetchImpl: async (input, init) => {
          const answer = await h.fake.fetch(input, init)
          if (markHellos && String(input).endsWith(CONNECTOR_PATHS.hello)) {
            answer.headers.set('x-orca-bot-moved', '1')
          }
          return answer
        }
      })
      cloud.connect()
      await settle(1_000)
      expect(h.fake.hellos).toHaveLength(1)
      const look = (bot: string) =>
        cloud.call(slackOf(bot), undefined, z.unknown(), { method: 'GET' })
      const switchAccount = async () => {
        state.account = 'grace'
        cloud.accountChanged()
        await settle(200)
        expect(h.fake.hellos).toHaveLength(2)
      }
      return { cloud, look, switchAccount }
    }

    it('says one hello for bots that moved together, with its poll held', async () => {
      const { cloud, look } = await start()
      // Already here, or an older cloud: nothing to say.
      h.fake.forced.set(slackOf('bot-0'), { status: 200, body: {} })
      await look('bot-0')
      h.fake.forced.set(slackOf('bot-0'), { ...MOVED, headers: { 'x-orca-bot-moved': '0' } })
      await look('bot-0')
      await settle(5_000)
      expect(h.fake.hellos).toHaveLength(1)

      const moved = Array.from({ length: 10 }, (_, index) => `bot-${index + 1}`)
      moved.forEach((bot) => h.fake.forced.set(slackOf(bot), MOVED))
      const polls = h.fake.requestsTo(CONNECTOR_PATHS.poll).length
      await Promise.all(moved.map(look))
      await settle(2_000)
      expect(h.fake.hellos).toHaveLength(2)
      // Its poll was never let go.
      expect(h.fake.requestsTo(CONNECTOR_PATHS.poll)).toHaveLength(polls)
      cloud.signOutStarted()
    })

    it('makes no later connection say hello, answered before or after the switch', async () => {
      const { cloud, look, switchAccount } = await start()
      h.fake.forced.set(slackOf('b1'), MOVED)
      h.fake.forced.set(slackOf('b2'), MOVED)
      h.fake.holdAfter.add(slackOf('b2'))
      await look('b1')
      const late = look('b2')
      await settle()
      await switchAccount()
      h.fake.release(slackOf('b2'))
      await late
      await settle(5_000)
      expect(h.fake.hellos).toHaveLength(2)
      cloud.signOutStarted()
    })

    it('never says hello because of a hello’s own answer', async () => {
      const { cloud, look } = await start(true)
      h.fake.forced.set(slackOf('b1'), MOVED)
      await look('b1')
      await settle(10_000)
      expect(h.fake.hellos).toHaveLength(2)
      cloud.signOutStarted()
    })

    it('leaves the wait after a refused poll as long as it is', async () => {
      const random = vi.spyOn(Math, 'random').mockReturnValue(0.5)
      const { cloud, look } = await start()
      h.fake.forced.set(slackOf('b1'), MOVED)
      h.fake.answerPoll({ status: 409, body: { error: 'hello_required' } })
      await settle(100)
      await look('b1')
      await settle(25_000)
      expect(h.fake.hellos).toHaveLength(1)
      await settle(10_000)
      expect(h.fake.hellos).toHaveLength(2)
      cloud.signOutStarted()
      random.mockRestore()
    })
  })

  it('asks at once for a share pressed while it waits to retry, but not inside a Retry-After', async () => {
    h.fake.features = ['bots.shares']
    h.fake.online = false
    const { client, machine } = startClient()
    await settle(60_000)
    h.fake.online = true
    machine.botList = [{ ...FAKE_BOT, sharedWith: [{ shareId: 's1', email: 'dora@example.com' }] }]
    const pressed = client.sharesHeld(['s1'])
    await settle(500)
    await expect(pressed).resolves.toEqual(['s1'])
    client.stop()

    // Connected, the share not held, and the cloud asks for 40 s: the press waits that out too.
    h.fake.sharesHeld = []
    const busy = startClient(undefined, undefined, (made) => (made.botList = machine.botList))
    await settle(100)
    h.fake.answerPoll({ status: 503, headers: { 'retry-after': '40' } })
    await settle(100)
    const said = h.fake.hellos.length
    const waiting = busy.client.sharesHeld(['s1'])
    // A new share says a changed hello of its own, which waits as well.
    const sharedWith = [{ shareId: 's2', email: 'erin@example.com' }]
    busy.machine.botList = [{ ...FAKE_BOT, sharedWith }]
    busy.client.sayChanged()
    await settle(35_000)
    expect(h.fake.hellos).toHaveLength(said)
    await settle(10_000)
    expect(h.fake.hellos.length).toBeGreaterThan(said)
    busy.client.stop()
    await waiting
  })

  it('refuses stale and unreadable deliveries without the seam, and still runs the rest', async () => {
    const { client, calls } = startClient()
    await settle()
    poll([
      { ...base, deliveryId: 'old', kind: 'send', text: 'hi', expiresAt: SERVER_NOW + 9_000 },
      { ...base, deliveryId: 'new-kind', kind: 'rewind' },
      { kind: 'no-id' },
      {
        ...base,
        deliveryId: 'nowhere',
        kind: 'start',
        agent: 'claude',
        placeId: '???',
        prompt: 'x'
      },
      { ...base, deliveryId: 'gone', kind: 'answer', promptId: 'p1', optionId: 'allow_once' },
      { ...base, deliveryId: 'c1', kind: 'cancel' }
    ])
    await settle()
    expect(calls.send).not.toHaveBeenCalled()
    expect(calls.start).not.toHaveBeenCalled()
    expect(h.fake.acks).toEqual(
      expect.arrayContaining([
        { deliveryId: 'old', step: 'done', result: { outcome: 'expired' } },
        { deliveryId: 'new-kind', step: 'done', result: { outcome: 'unsupported' } },
        { deliveryId: 'nowhere', step: 'done', result: { outcome: 'unsupported' } },
        { deliveryId: 'gone', step: 'received' },
        {
          deliveryId: 'gone',
          step: 'done',
          result: { outcome: 'refused', reason: 'external_conversation_not_found' }
        },
        { deliveryId: 'c1', step: 'done', result: { outcome: 'accepted' } }
      ])
    )
    expect(h.fake.acks).not.toContainEqual({ deliveryId: 'old', step: 'received' })
    client.stop()
  })

  it('runs the deadline from when the poll was answered, so a held poll does not shorten it', async () => {
    const { client, calls } = startClient()
    await settle()
    // The poll is held 40 s; the cloud stamps serverNow when it answers.
    await settle(40_000)
    const answeredAt = SERVER_NOW + 40_000
    poll(
      [
        {
          ...base,
          deliveryId: 'held',
          kind: 'send',
          text: 'hi',
          askedAt: answeredAt - 2_000,
          expiresAt: answeredAt + 300_000
        }
      ],
      { serverNow: answeredAt }
    )
    await settle()
    // The cloud's clock read from the local deadline: answered 2 s after it was asked, not 42 s.
    expect(calls.send).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      'held',
      expect.objectContaining({ sent: { askedAt: answeredAt - 2_000, waitedMs: 2_000 } })
    )
    client.stop()
  })

  it('recovers deliveries an earlier process received from their receipts, never re-running them', async () => {
    const seam = fakeSeam()
    seam.recorded.set('d1', { outcome: 'accepted' })
    const { client, calls } = startClient(seam)
    await settle()
    poll([], {
      unsettled: [
        { deliveryId: 'd1', conversation },
        { deliveryId: 'd2', conversation }
      ]
    })
    await settle()
    expect(h.fake.acks).toEqual([
      { deliveryId: 'd1', step: 'done', result: { outcome: 'accepted' } },
      { deliveryId: 'd2', step: 'done', result: { outcome: 'unknown', reason: 'no_local_record' } }
    ])
    expect(calls.send).not.toHaveBeenCalled()
    expect(calls.start).not.toHaveBeenCalled()
    client.stop()
  })

  it('never confirms a resent trigger received while its run starts, so a quit leaves it to be resent', async () => {
    const { client, machine } = startClient()
    let finish: (taken: boolean) => void = () => {}
    const run = vi.fn(() => new Promise<boolean>((resolve) => (finish = resolve)))
    machine.runTrigger = run
    await settle()
    const trigger = {
      ...base,
      deliveryId: 'tr1',
      kind: 'trigger',
      automationId: 'auto-1',
      triggerId: 't1',
      botId: 'bot-1',
      event: { key: 'T1:C1:1.1', actorId: 'U0MEMBER', occurredAt: SERVER_NOW }
    }
    poll([trigger])
    await settle()
    // Its lease ran out while the run starts: the resend is dropped, never confirmed received.
    poll([trigger])
    await settle()
    expect(run).toHaveBeenCalledTimes(1)
    expect(h.fake.acks).toEqual([])
    finish(true)
    await settle()
    expect(h.fake.acks).toEqual([
      { deliveryId: 'tr1', step: 'done', result: { outcome: 'accepted' } }
    ])
    client.stop()
  })

  it('admits nothing once stopped: not a late poll answer, not a late result', async () => {
    const seam = fakeSeam()
    const late = Promise.withResolvers<Delivery>()
    seam.outcomes.set('d1', late.promise)
    const { client, calls } = startClient(seam)
    await settle()
    poll([{ ...base, deliveryId: 'd1', kind: 'send', text: 'hi' }])
    await settle()
    h.fake.pollReplyDelayMs = 1_000
    poll([{ ...base, deliveryId: 'd2', kind: 'send', text: 'late' }])
    await settle(10)
    client.stop()
    late.resolve({ outcome: 'accepted' })
    await settle(2_000)
    expect(calls.send).toHaveBeenCalledTimes(1)
    expect(h.fake.acks).toEqual([{ deliveryId: 'd1', step: 'received' }])
  })

  it('settles a recovered delivery whose earlier run fails as unknown, never running it again', async () => {
    const seam = fakeSeam()
    seam.calls.recorded.mockRejectedValueOnce(new Error('launch_failed'))
    const { client, calls } = startClient(seam)
    await settle()
    poll([], { unsettled: [{ deliveryId: 'd1', conversation }] })
    await settle()
    expect(h.fake.acks).toEqual([
      { deliveryId: 'd1', step: 'done', result: { outcome: 'unknown', reason: 'launch_failed' } }
    ])
    expect(calls.send).not.toHaveBeenCalled()
    client.stop()
  })

  it('sends a done again under a new hello when the old one was still in flight', async () => {
    const seam = fakeSeam()
    const sent = Promise.withResolvers<Delivery>()
    seam.outcomes.set('d1', sent.promise)
    const { client, machine } = startClient(seam)
    await settle()
    poll([{ ...base, deliveryId: 'd1', kind: 'send', text: 'hi' }])
    await settle()
    h.fake.holdBefore.add(CONNECTOR_PATHS.acks)
    sent.resolve({ outcome: 'accepted' })
    await settle()
    machine.botList = [FAKE_BOT]
    poll([], { unsettled: [{ deliveryId: 'd1', conversation }] })
    await settle()
    expect(h.fake.hellos).toHaveLength(2)
    expect(h.fake.hellos.at(-1)).toMatchObject({ bots: [FAKE_BOT] })
    h.fake.release(CONNECTOR_PATHS.acks)
    await settle(5_000)
    expect(h.fake.acks).toContainEqual({
      deliveryId: 'd1',
      step: 'done',
      result: { outcome: 'accepted' }
    })
    client.stop()
  })

  it('posts a reply to Orca Cloud with its turn, and a resend with the same id posts once', async () => {
    const { client } = startClient()
    await settle()
    const body = { replyId: 'r1', conversation, turnId: 7, text: 'done' }
    await expect(client.reply(body)).resolves.toEqual({
      ok: true,
      value: { status: 'posted', messageId: '1793.0042' }
    })
    await client.reply(body)
    expect([...h.fake.replies.values()]).toEqual([{ v: 1, ...body }])
    client.stop()
  })
})

describe('Slack-bound words from the client', () => {
  const review = {
    comments: [{ path: 'src/a.ts', line: 3, body: 'Screenshot at /Users/ada/shots/a.png' }]
  }

  it('sends a Slack reply and its notes with home prefixes folded to ~/ and no OS username', async () => {
    const { client, machine } = startClient()
    await settle()
    const text =
      'Report: ![side by side](~/.orca/reports/r/side.png) and [ov.conf](file:///Users/stometa/.openviking/server/ov.conf)'
    await client.reply({ replyId: 'r1', conversation, turnId: 7, text, review })
    expect(h.fake.replies.get('r1')).toEqual({
      v: 1,
      replyId: 'r1',
      conversation,
      turnId: 7,
      text: 'Report: side by side (`~/.orca/reports/r/side.png`) and `~/.openviking/server/ov.conf`\n\nsrc/a.ts:3: Screenshot at ~/shots/a.png'
    })

    h.fake.features = ['review']
    machine.botList = [FAKE_BOT]
    client.sayChanged()
    await settle()
    await client.reply({ replyId: 'r2', conversation, turnId: 7, text, review })
    expect(h.fake.replies.get('r2')).toEqual({
      v: 1,
      replyId: 'r2',
      conversation,
      turnId: 7,
      text: 'Report: side by side (`~/.orca/reports/r/side.png`) and `~/.openviking/server/ov.conf`',
      review: { comments: [{ path: 'src/a.ts', line: 3, body: 'Screenshot at ~/shots/a.png' }] }
    })
    client.stop()
  })
})
