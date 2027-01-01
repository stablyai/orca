import { createHash, randomBytes } from 'node:crypto'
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
    const atProvider = new Set<string>()
    let holding = false
    edge.reply = (phone, seq) => {
      atProvider.add(`${phone}:${seq}`)
      return { status: 200, ms: holding ? 10_000 : 60 }
    }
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
    try {
      for (let kill = 0; kill < 5; kill++) {
        await sleep(1500 + kill * 170)
        // The provider stalls until accepted alerts pile up, so each kill has some that only the saved queue holds.
        holding = true
        const waiting = () => [...accepted].filter((key) => !atProvider.has(key)).length
        await expect.poll(waiting, { timeout: 30_000 }).toBeGreaterThan(12)
        await edge.kill()
        holding = false
        await edge.run()
      }
      await sleep(1500)
    } finally {
      running = false
      await Promise.all(traffic)
    }
    const delivered = () => new Set(edge.deliveries.map((sent) => `${sent.phone}:${sent.seq}`))
    await until(() => [...accepted].every((key) => delivered().has(key)), 60_000)
    const repeats = edge.deliveries.length - delivered().size
    console.log(`accepted ${accepted.size}, repeats ${repeats}`)
    // Only alerts sent in the last moments before a kill can repeat: at most one per phone.
    expect(repeats).toBeLessThanOrEqual(5 * phones.length * 2)
  }
)

it(
  'keeps the text and IDs of an alert in memory only, and sends general text after a restart',
  { timeout: 120_000 },
  async () => {
    edge = await new EdgeHarness().start({ SHARD_COUNT: '1' })
    const secret = {
      title: 'secret title',
      body: 'secret reply',
      worktreeId: 'repo::/secret-folder',
      paneKey: 'secret-pane',
      executionHost: 'runtime:secret-server'
    }
    const [target, dismissed] = [phone(), phone()]
    const host = await edge.host([target, dismissed])
    // A retry in the same memory still has everything.
    let refusals = 1
    edge.reply = () => ({ status: refusals-- > 0 ? 503 : 200 })
    await host.send([target], 1, { ...secret, notificationId: 'agent:secret-1' })
    await until(() => edge.deliveries.length === 1)
    for (const part of ['secret title', 'secret reply', 'secret-folder', 'agent:secret-1']) {
      expect(edge.deliveries[0]!.sent).toContain(part)
    }

    edge.reply = () => ({ status: 503 })
    await host.send([target], 2, { ...secret, notificationId: 'agent:secret-2' })
    await host.send([dismissed], 3, { ...secret, notificationId: 'agent:secret-3' })
    await host.send([target], 4, { ...secret, notificationId: 'agent:secret-4' })
    await edge.kill()
    const stored = edge.stored()
    expect(stored).toContain('New reply. Open Orca to view.')
    expect(stored).not.toContain('secret')
    // The hash the provider gets, which anyone can compute from a guess at the ID.
    const collapseId = (seq: number) =>
      createHash('sha256')
        .update(JSON.stringify([host.fingerprint, `agent:secret-${seq}`]))
        .digest('hex')
    expect([2, 3, 4].filter((seq) => stored.includes(collapseId(seq)))).toEqual([])
    await edge.run()
    // Its ID is gone, and it must still find the alert it dismisses.
    await host.send([dismissed], 5, {
      ...secret,
      notificationId: 'agent:secret-3',
      kind: 'dismiss'
    })
    edge.reply = () => ({ status: 200 })
    await until(() => edge.deliveries.length === 4, 60_000)
    await sleep(2000)
    const after = edge.deliveries.slice(1)
    const got = (to: string) => after.filter((sent) => sent.phone === to).map((sent) => sent.seq)
    // The one tried more often may wait longer.
    expect(got(target).sort()).toEqual([2, 4])
    expect(got(dismissed)).toEqual([5])
    for (const { sent, seq, collapseId: got } of after.filter((alert) => alert.kind === 'alert')) {
      expect(sent).toContain('New reply. Open Orca to view.')
      expect(sent).not.toContain('secret')
      // The same as before the restart, so a repeat replaces the alert on the phone.
      expect(got).toBe(collapseId(seq))
    }
    await until(() => edge.reports.some((report) => report.delivery_general === 2), 45_000)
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
    await edge.internal('hosts/offer', {
      hostFingerprint: host.fingerprint,
      devices: [device],
      readAt: Date.now()
    })
    expect(await host.send([gone], 4)).toMatchObject([{ status: 'error' }])
  }
)

it(
  'replaces a token Apple or Google refuses, and still delivers',
  { timeout: 120_000 },
  async () => {
    edge = await new EdgeHarness().start()
    const [ios, android] = [phone(), phone()]
    edge.reply = (target, _seq, authorization) => {
      if (!authorization.endsWith('token-1')) {
        return { status: 200 }
      }
      return target === ios
        ? { status: 403, body: '{"reason":"ExpiredProviderToken"}' }
        : { status: 401, body: '{"error":{"status":"UNAUTHENTICATED"}}' }
    }
    await (await edge.host([ios])).send([ios], 1)
    await (await edge.host([android], 'android')).send([android], 1)
    await until(() => edge.deliveries.length === 2, 110_000)
    expect(edge.tokensServed).toBeLessThanOrEqual(3)
  }
)

it('keeps other phones quick while a provider hangs for some', { timeout: 90_000 }, async () => {
  // One shard, so that every phone here shares it.
  edge = await new EdgeHarness().start({ SHARD_COUNT: '1' })
  const stuck = Array.from({ length: 20 }, phone)
  const quick = Array.from({ length: 20 }, phone)
  edge.reply = (target) => ({ status: 200, ms: stuck.includes(target) ? 8000 : 20 })
  const [slow, other] = [await edge.host(stuck), await edge.host(quick)]
  await slow.send(stuck, 1)
  await sleep(500)
  const started = Date.now()
  await other.send(quick, 1)
  await until(() => edge.deliveries.length === 20, 6000)
  expect(Date.now() - started).toBeLessThan(3000)
  await until(() => edge.deliveries.length === 40)
})

it('serves other hosts while one sends all it can', { timeout: 120_000 }, async () => {
  edge = await new EdgeHarness().start({ SHARD_COUNT: '1' })
  edge.reply = () => ({ status: 503 })
  const phones = Array.from({ length: 20 }, phone)
  const flooder = await edge.host(phones)
  const target = phone()
  const other = await edge.host([target])
  let sent = 0
  // More at once and wrangler's own local proxy drops connections.
  const flood = Array.from({ length: 40 }, async () => {
    while (sent < 280) {
      const answer = await flooder.post(phones, ++sent, { worktreeId: 'w'.repeat(400) })
      expect(answer.status).toBe(200)
    }
  })
  for (let seq = 1; seq <= 10; seq++) {
    expect(await other.send([target], seq)).toMatchObject([{ status: 'queued' }])
  }
  await Promise.all(flood)
})

it(
  'sends to iPhones while Google issues no token, and to Android phones once it does',
  { timeout: 120_000 },
  async () => {
    edge = new EdgeHarness()
    edge.googleDown = true
    await edge.start()
    const authorizations = new Set<string>()
    const [ios, android] = [phone(), phone()]
    edge.reply = (to, _seq, authorization) => {
      if (to === ios) {
        authorizations.add(authorization)
      }
      return { status: 200 }
    }
    const mac = await edge.host([ios])
    const linux = await edge.host([android], 'android')
    await linux.send([android], 1)
    await mac.send([ios], 1)
    await until(() => edge.deliveries.length === 1, 5000)
    // Past the retry gap, so the gateway is asked again meanwhile.
    await sleep(11_000)
    await mac.send([ios], 2)
    await until(() => edge.deliveries.length === 2, 5000)
    await until(() => edge.tokensServed >= 2)
    expect(edge.deliveries.every((sent) => sent.phone === ios)).toBe(true)
    // One Apple token throughout: Apple refuses one that changes too often.
    expect(authorizations.size).toBe(1)
    expect(edge.tokensServed).toBeLessThanOrEqual(4)
    edge.googleDown = false
    await linux.send([android], 2)
    await until(() => edge.deliveries.some((sent) => sent.phone === android), 60_000)
  }
)

it(
  'replaces an Apple token Apple refuses while Google issues none',
  { timeout: 90_000 },
  async () => {
    edge = new EdgeHarness()
    edge.googleDown = true
    await edge.start()
    const [ios, android] = [phone(), phone()]
    let refused = ''
    edge.reply = (_to, _seq, authorization) => {
      refused ||= authorization
      return authorization === refused
        ? { status: 403, body: '{"reason":"ExpiredProviderToken"}' }
        : { status: 200 }
    }
    const mac = await edge.host([ios])
    const linux = await edge.host([android], 'android')
    await linux.send([android], 1)
    await until(() => edge.tokensServed === 1)
    // Saved by now, so the new object starts with it.
    await sleep(1000)
    // A new object may ask for a replacement at once, but only if Google's failure does not count.
    await edge.kill()
    await edge.run()
    await sleep(1000)
    await linux.send([android], 2)
    await sleep(1000)
    await mac.send([ios], 1)
    await until(() => edge.deliveries.some((sent) => sent.phone === ios), 40_000)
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

it('signs a host out when its shard was never offered it', { timeout: 90_000 }, async () => {
  edge = await new EdgeHarness().start({ EDGE_PERCENT: '0' })
  // Refused at the offer, so only its session exists.
  const host = await edge.host([])
  await edge.kill()
  await edge.run({ EDGE_PERCENT: '100' })
  expect((await host.post([phone()], 1)).status).toBe(401)
  const offer = { hostFingerprint: host.fingerprint, devices: [], readAt: Date.now() }
  await edge.internal('hosts/offer', offer)
  // No phones, but known: signing in again would not help.
  expect(await host.send([phone()], 1)).toMatchObject([{ status: 'error' }])
  await edge.kill()
  await edge.run()
  expect(await host.send([phone()], 1)).toMatchObject([{ status: 'error' }])
})

it(
  'reports what it counted to the gateway, and again after a refusal',
  { timeout: 150_000 },
  async () => {
    edge = await new EdgeHarness().start()
    edge.refusesReports = true
    const ios = phone()
    const host = await edge.host([ios])
    await host.send([ios], 1)
    await until(() => edge.reports.length > 0, 45_000)
    edge.refusesReports = false
    await host.send([ios], 2)
    await until(() => edge.reports.length > 1, 45_000)
    expect(edge.reports[0]).toMatchObject({ send_queued: 1, delivery_sent: 1 })
    expect(edge.reports[1]).toMatchObject({ send_queued: 2, delivery_sent: 2 })
  }
)

it(
  'gives a host back when its shard does not answer, and says so',
  { timeout: 90_000 },
  async () => {
    edge = await new EdgeHarness().start()
    const target = phone()
    const host = await edge.host([target])
    await edge.kill()
    // No shard can be found with this count.
    await edge.run({ SHARD_COUNT: '0' })
    expect((await host.post([target], 1)).status).toBe(401)
    await until(() => edge.reports.some((report) => report.edge_refused === 1))
    await edge.kill()
    await edge.run({ SHARD_COUNT: '2' })
    expect(await host.send([target], 1)).toMatchObject([{ status: 'queued' }])
  }
)
