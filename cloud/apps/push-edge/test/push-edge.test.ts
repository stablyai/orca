import { randomBytes } from 'node:crypto'
import { afterEach, expect, it } from 'vitest'
import { call, EdgeHarness, sleep, until } from './edge-harness'

let edge: EdgeHarness
afterEach(() => edge.stop())
const phone = (): string => randomBytes(32).toString('hex')

it(
  'delivers to iPhones and Android phones once, in order, one at a time',
  { timeout: 90_000 },
  async () => {
    edge = await new EdgeHarness().start()
    edge.providerMs = 40
    const [ios, android] = [phone(), phone()]
    const mac = await edge.host([ios])
    const linux = await edge.host([android], 'android')
    for (let seq = 1; seq <= 5; seq++) {
      const answers = await Promise.all([
        mac.send([ios], seq),
        mac.send([ios], seq),
        linux.send([android], seq)
      ])
      expect(answers.flat().every((answer) => answer.status === 'queued')).toBe(true)
    }
    await Promise.all(Array.from({ length: 20 }, (_, index) => mac.send([ios], 6 + index)))
    await until(() => edge.deliveries.length >= 30)
    await sleep(500)
    expect(edge.deliveries.filter((sent) => sent.phone === ios)).toHaveLength(25)
    expect(
      edge.deliveries.filter((sent) => sent.phone === android).map((sent) => sent.seq)
    ).toEqual([1, 2, 3, 4, 5])
    expect(edge.overlaps).toBe(0)
    expect(edge.tokensServed).toBe(1)
  }
)

it(
  'loses nothing it accepted when the machine dies again and again',
  { timeout: 240_000 },
  async () => {
    edge = await new EdgeHarness().start()
    edge.providerMs = 60
    const phones = Array.from({ length: 12 }, phone)
    const hosts = await Promise.all(
      [0, 1, 2, 3].map((index) => edge.host(phones.slice(index * 3, index * 3 + 3)))
    )
    const accepted = new Set<string>()
    let running = true
    let seq = 0
    const traffic = hosts.map(async (host, index) => {
      while (running && seq < 1100) {
        const number = ++seq
        const target = phones[index * 3 + (number % 3)]!
        // As the desktop does: one more try, later.
        for (const wait of [0, 2000, 4000]) {
          await sleep(wait)
          const answer = await host.send([target], number).catch(() => null)
          if (answer?.[0]?.status === 'queued') {
            accepted.add(`${target}:${number}`)
            break
          }
        }
      }
    })
    for (let kill = 0; kill < 5; kill++) {
      await sleep(1500 + kill * 170)
      await edge.kill()
      await edge.run()
    }
    await sleep(1500)
    running = false
    await Promise.all(traffic)
    const delivered = () => new Set(edge.deliveries.map((sent) => `${sent.phone}:${sent.seq}`))
    await until(() => [...accepted].every((key) => delivered().has(key)), 60_000)
    expect(accepted.size).toBeGreaterThan(60)
    const repeats = edge.deliveries.length - delivered().size
    console.log(`accepted ${accepted.size}, repeats ${repeats}`)
    // Only alerts sent in the last moments before a kill can repeat: at most one per phone.
    expect(repeats).toBeLessThanOrEqual(5 * phones.length * 2)
  }
)

it('resumes a saved queue after a restart with no new traffic', { timeout: 120_000 }, async () => {
  edge = await new EdgeHarness().start()
  edge.reply = () => ({ status: 503 })
  const phones = Array.from({ length: 15 }, phone)
  const host = await edge.host(phones)
  await host.send(phones, 1)
  await edge.kill()
  edge.reply = () => ({ status: 200 })
  await edge.run()
  await until(() => edge.deliveries.length === 15, 45_000)
})

it(
  'retries what can work, stops for a dead phone, and revives it when it registers again',
  { timeout: 90_000 },
  async () => {
    edge = await new EdgeHarness().start()
    const [busy, gone] = [phone(), phone()]
    let refusals = 2
    edge.reply = (target) =>
      target === gone
        ? { status: 410, body: '{"reason":"Unregistered"}' }
        : refusals-- > 0
          ? { status: 503 }
          : { status: 200 }
    const host = await edge.host([busy, gone])
    await host.send([busy, gone], 1)
    await until(() => edge.deliveries.length === 1)
    expect(await host.send([busy, gone], 2)).toMatchObject([
      { status: 'queued' },
      { status: 'dead' }
    ])
    edge.reply = () => ({ status: 200 })
    const device = {
      registrationId: gone,
      platform: 'ios',
      token: gone,
      apnsEnvironment: 'production',
      dead: false,
      version: 1
    }
    expect(
      (await edge.internal('devices/put', { hostFingerprint: host.fingerprint, device })).status
    ).toBe(200)
    expect(await host.send([gone], 3)).toMatchObject([{ status: 'queued' }])
    await edge.internal('devices/delete', {
      hostFingerprint: host.fingerprint,
      registrationId: gone
    })
    await edge.internal('hosts/offer', { hostFingerprint: host.fingerprint, devices: [device] })
    expect(await host.send([gone], 4)).toMatchObject([{ status: 'error' }])
  }
)

it(
  'replaces a provider token Apple refuses, and still delivers',
  { timeout: 120_000 },
  async () => {
    edge = await new EdgeHarness().start()
    edge.reply = (_phone, _seq, authorization) =>
      authorization.endsWith('token-1')
        ? { status: 403, body: '{"reason":"ExpiredProviderToken"}' }
        : { status: 200 }
    const target = phone()
    const host = await edge.host([target])
    await host.send([target], 1)
    await until(() => edge.deliveries.length === 1, 100_000)
    expect(edge.tokensServed).toBe(2)
  }
)

it(
  'honours a receipt from another host, on this edge or the gateway',
  { timeout: 90_000 },
  async () => {
    edge = await new EdgeHarness().start()
    const target = phone()
    const server = await edge.host([target])
    const laptop = await edge.host(['laptop-registration'])
    const device = {
      registrationId: 'laptop-registration',
      platform: 'ios',
      token: target,
      apnsEnvironment: 'production',
      dead: false,
      version: 2
    }
    await edge.internal('devices/put', { hostFingerprint: laptop.fingerprint, device })
    const [{ receiptId } = { receiptId: '' }] = await server.send([target], 1, {}, 'request')
    await until(() => edge.deliveries.length === 1)
    await laptop.send(['laptop-registration'], 1, {}, receiptId)
    await sleep(1000)
    expect(edge.deliveries).toHaveLength(1)
    await laptop.send(['laptop-registration'], 2, {}, crypto.randomUUID())
    await until(() => edge.deliveries.length === 2)
    edge.covered = true
    await laptop.send(['laptop-registration'], 3, {}, crypto.randomUUID())
    await sleep(1000)
    expect(edge.deliveries).toHaveLength(2)
  }
)

it(
  'signs a host out when it is no longer served, and refuses strangers',
  { timeout: 90_000 },
  async () => {
    edge = await new EdgeHarness().start({ EDGE_PERCENT: '100' })
    const target = phone()
    const host = await edge.host([target])
    expect(host.accepted).toBe(true)
    await host.send([target], 1)
    expect((await call(`${edge.origin}/v1/send`, { method: 'POST', body: '{}' })).status).toBe(401)
    expect((await call(`${edge.origin}/internal/status`, { method: 'POST' })).status).toBe(404)
    expect((await host.post([target], 2, { title: 'x'.repeat(20_000) })).status).toBe(413)
    expect((await host.post([target], 2, { kind: 'badge' })).status).toBe(400)
    await edge.kill()
    await edge.run({ EDGE_PERCENT: '0' })
    expect((await host.post([target], 2)).status).toBe(401)
    expect((await edge.host([phone()])).accepted).toBe(false)
    await edge.kill()
    await edge.run({ EDGE_HOSTS: host.fingerprint })
    expect(await host.send([target], 2)).toMatchObject([{ status: 'queued' }])
  }
)
