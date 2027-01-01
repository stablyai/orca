// A full host in local workerd, driven by the shipped desktop client: dead phone sockets, sleeping
// objects, a control rebind and (with SLOTS_OLD_APP) a rollback to an older version and back.
//   npx tsx test/slots-workerd.ts
//   SLOTS_OLD_APP=<relay-edge folder of the previous version> npx tsx test/slots-workerd.ts
import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { exportJWK, generateKeyPair, type KeyLike } from 'jose'
import WebSocket from 'ws'
import {
  RELAY_PHONE_AUTH_HEADER,
  encodeRelayPhoneAuthHeader
} from '../../../../src/shared/remote-runtime/relay/mobile-relay-phone-protocol'
import {
  RELAY_HOST_DATA_ATTACHED_HEADER,
  RELAY_HOST_DATA_GENERATION_HEADER,
  RELAY_HOST_DATA_TICKET_HEADER
} from '@orca-cloud/relay-contract'
import {
  DIRECTOR,
  EPOCH,
  ORIGIN,
  PORT,
  SIGNING_KEY,
  WS_ORIGIN,
  assign,
  b64url,
  control,
  mint,
  newHost,
  record,
  results,
  sha,
  sleep,
  waitFor,
  type Host
} from './harness-mvp-object'
import { groupStop } from './dev-server'
import { SPLICE_SLOTS } from '../src/splice-slot'

// Longer than the 10 s after which workerd puts an idle object to sleep.
const SILENT_MS = 16_000

let log = ''
async function startEdge(
  app: string,
  entry: string,
  stateDir: string,
  jwks: string,
  reclaim: boolean
): Promise<() => Promise<void>> {
  const vars: Record<string, string> = {
    EDGE_BACKEND: 'object',
    ADMIN_SIGNING_KEY: SIGNING_KEY,
    ADMIN_ISSUER: DIRECTOR,
    RELAY_JWKS: jwks,
    PING_INTERVAL_MS: '3000',
    SILENCE_TIMEOUT_MS: '9000',
    ORPHAN_GRACE_MS: '20000',
    SPLICE_COLO_SAMPLE: '1',
    ...(reclaim ? { SLOT_RECLAIM_SILENT_MS: String(SILENT_MS) } : {})
  }
  const dev: ChildProcess = spawn(
    'npx',
    [
      'wrangler',
      'dev',
      entry,
      '--port',
      String(PORT),
      '--ip',
      '127.0.0.1',
      '--persist-to',
      stateDir,
      ...Object.entries(vars).flatMap(([name, value]) => ['--var', `${name}:${value}`])
    ],
    { cwd: app, stdio: ['ignore', 'pipe', 'pipe'], detached: true }
  )
  const stop = groupStop(dev)
  dev.stdout?.on('data', (d) => (log += d))
  dev.stderr?.on('data', (d) => (log += d))
  for (
    let i = 0;
    !(await fetch(`${ORIGIN}/health`).then(
      (r) => r.ok,
      () => false
    ));
    i++
  ) {
    if (i > 120) {
      throw new Error(`wrangler dev did not start:\n${log}`)
    }
    await sleep(500)
  }
  return async () => {
    stop()
    await waitFor(() => dev.exitCode !== null || dev.signalCode !== null, 5_000)
    await sleep(500)
  }
}

const metrics = (event: string) =>
  [...log.matchAll(/METRIC (\[.*\])/g)]
    .map((m) => JSON.parse(m[1]) as [string[], number[]])
    .filter(([blobs]) => blobs[0] === event)

// As a shipped phone: the credential on the upgrade, then the redundant relay-auth frame.
async function dial(host: Host, credential: string) {
  const ws = new WebSocket(`${WS_ORIGIN}/v1/connect/${host.relayHostId}`, {
    perMessageDeflate: false,
    headers: { [RELAY_PHONE_AUTH_HEADER]: encodeRelayPhoneAuthHeader(credential) }
  })
  const state = {
    hello: null as Record<string, unknown> | null,
    closed: null as number | null,
    echoes: 0
  }
  ws.on('open', () =>
    ws.send(JSON.stringify({ type: 'relay-auth', v: 1, mode: 'connect', credential }))
  )
  ws.on('message', (raw) => {
    if (state.hello === null) {
      state.hello = JSON.parse(raw.toString()) as Record<string, unknown>
    } else {
      state.echoes++
    }
  })
  ws.on('close', (code) => (state.closed = code))
  ws.on('error', () => {})
  await waitFor(() => state.hello !== null || state.closed !== null, 12_000)
  const echo = async () => {
    const before = state.echoes
    if (ws.readyState === ws.OPEN) {
      ws.send('sealed')
    }
    return waitFor(() => state.echoes > before, 3_000)
  }
  const admitted = state.hello?.ok === true
  // The desktop drops a phone that says nothing within its attach deadline.
  return {
    ws,
    state,
    echo,
    outcome: !admitted
      ? (state.hello?.code ?? state.closed)
      : (await echo())
        ? 'admitted'
        : 'no echo'
  }
}
type Phone = Awaited<ReturnType<typeof dial>>

// The device is gone but nobody told the network: nothing is read, answered or closed from here on.
const goDark = (phone: Phone) =>
  (phone.ws as unknown as { _socket: { pause(): void } })._socket.pause()

async function pairedHost(key: KeyLike, devices: string[]) {
  const host = newHost()
  const tokens = Object.fromEntries(devices.map((device) => [device, b64url(randomBytes(32))]))
  await assign(host.relayHostId, 'edge', EPOCH, [])
  const desktop = control(host, await mint(key, host.relayHostId))
  const ack = await desktop.client.connect()
  desktop.attach(ack.generation)
  for (const device of devices) {
    await desktop.client.installCredential({
      reqId: `install-${device}`,
      relayDeviceId: device,
      newResumeTokenHash: sha(tokens[device]),
      authorization: { mode: 'authenticated-direct', directAuthId: `direct-${device}` }
    })
  }
  return { host, desktop, ack, dial: (device: string) => dial(host, tokens[device]) }
}

async function deadSockets(key: KeyLike): Promise<void> {
  const { host, desktop, ack, dial: dialAs } = await pairedHost(key, ['a', 'b', 'c'])
  const dead = await dialAs('a')
  const others: Phone[] = []
  for (let i = 0; i < 31; i++) {
    others.push(await dialAs('b'))
  }
  record(
    'S1 32 splices admitted',
    [dead, ...others].every((p) => p.outcome === 'admitted'),
    [dead, ...others].map((p) => p.outcome).join()
  )
  goDark(dead)
  const tooSoon = await dialAs('a')
  record(
    'S1 a device whose socket just died is refused 4429 at the cap',
    tooSoon.outcome === 4429,
    String(tooSoon.outcome)
  )
  const talker = others[0]
  const talk = setInterval(() => void talker.echo(), 2_000)
  const startsBefore = log.split('SPLICE_START').length
  await sleep(SILENT_MS + 1_000)
  const stranger = await dialAs('c')
  const startsAfter = log.split('SPLICE_START').length
  // 32 even splices fill every slot object; only the talker's stays awake.
  record(
    'S2 idle splice objects slept: the next full-host check started them again',
    startsAfter - startsBefore >= SPLICE_SLOTS - 1,
    `starts=${startsAfter - startsBefore}`
  )
  record(
    'S2 another device gets no slot from the dead one: 4429',
    stranger.outcome === 4429 && dead.state.closed === null,
    String(stranger.outcome)
  )
  const back = await dialAs('a')
  record(
    "S2 the dead socket's own device takes its slot back after the silence",
    back.outcome === 'admitted' && (await back.echo()),
    String(back.outcome)
  )
  record(
    'S2 every other splice still forwards',
    (await Promise.all(others.map((p) => p.echo()))).every(Boolean)
  )
  ;(dead.ws as unknown as { _socket: { resume(): void } })._socket.resume()
  await waitFor(() => dead.state.closed !== null, 3_000)
  record(
    'S2 the replaced socket closes 4408',
    dead.state.closed === 4408,
    String(dead.state.closed)
  )
  const again = await dialAs('a')
  record(
    'S2 the new splice is not replaced while it is fresh',
    again.outcome === 4429 && back.state.closed === null,
    String(again.outcome)
  )
  const outcomes = metrics('slots_full').map(([blobs]) => blobs[1])
  record(
    'S2 slots_full: refused, refused, reclaimed, refused',
    outcomes.join() === 'refused,refused,reclaimed,refused',
    JSON.stringify(metrics('slots_full'))
  )
  record(
    'S2 splice_colo reported',
    metrics('splice_colo').length > 0,
    `${metrics('splice_colo').length} points, first ${JSON.stringify(metrics('splice_colo')[0])}`
  )
  const named = metrics('slots_full').concat(
    metrics('data_refused'),
    metrics('attach_timeout'),
    metrics('splice_colo')
  )
  record('S2 the metrics name no host', !JSON.stringify(named).includes(host.relayHostId))

  // The desktop's control drops and rebinds: its splices stay, and stay judged by their silence.
  clearInterval(talk)
  ;(desktop.client as unknown as { socket: { terminate(): void } }).socket.terminate()
  await waitFor(() => desktop.events.closes.length > 0, 3_000)
  const rebound = control(host, await mint(key, host.relayHostId), EPOCH, {
    rebind: { previousGeneration: ack.generation, controlResumeSecret: ack.controlResumeSecret }
  })
  const reboundAck = await rebound.client.connect()
  rebound.attach(reboundAck.generation)
  record(
    'S3 the control rebinds with its splices',
    reboundAck.activeConnIds.length === 8 &&
      reboundAck.generation === ack.generation &&
      (await back.echo()),
    `active=${reboundAck.activeConnIds.length}`
  )
  goDark(back)
  await sleep(SILENT_MS + 1_000)
  // Two dials at once for one silent slot of device `a`.
  const pair = await Promise.all([dialAs('a'), dialAs('a')])
  record(
    'S3 after the rebind one of two simultaneous dials takes the dead slot, the other hears 4429',
    pair
      .map((p) => String(p.outcome))
      .sort()
      .join() === '4429,admitted' && rebound.events.opens.length === 1,
    pair.map((p) => p.outcome).join()
  )
  for (const p of [dead, back, ...others, ...pair]) {
    p.ws.terminate()
  }
  rebound.client.closeNow()
}

// One ticket, two data sockets: both attached would each answer the same phone.
async function oneDataSocket(key: KeyLike): Promise<void> {
  const host = newHost()
  const token = b64url(randomBytes(32))
  await assign(host.relayHostId, 'edge', EPOCH, [])
  const desktop = control(host, await mint(key, host.relayHostId))
  const { generation } = await desktop.client.connect()
  await desktop.client.installCredential({
    reqId: 'install-a',
    relayDeviceId: 'a',
    newResumeTokenHash: sha(token),
    authorization: { mode: 'authenticated-direct', directAuthId: 'direct-a' }
  })
  const phone = dial(host, token)
  await waitFor(() => desktop.events.opens.length > 0, 5_000)
  const { connId, connTicket } = desktop.events.opens[0] as { connId: string; connTicket: string }
  const answers: string[] = []
  const sockets = [0, 1].map(() => {
    const ws = new WebSocket(`${WS_ORIGIN}/v1/host/data/${connId}`, {
      perMessageDeflate: false,
      headers: {
        [RELAY_HOST_DATA_TICKET_HEADER]: connTicket,
        [RELAY_HOST_DATA_GENERATION_HEADER]: String(generation)
      }
    })
    // Not the refusal's 4401: local workerd holds a close sent before the 101 until the object sleeps.
    ws.on('upgrade', ({ headers }) =>
      answers.push(headers[RELAY_HOST_DATA_ATTACHED_HEADER] === '1' ? 'attached' : 'refused')
    )
    ws.on('message', (raw, binary) => ws.send(raw, { binary }))
    ws.on('error', () => {})
    return ws
  })
  const { ws, outcome } = await phone
  await waitFor(() => answers.length === 2, 5_000)
  record(
    'S5 of two data sockets with one ticket, one is attached and the other refused',
    outcome === 'admitted' && answers.sort().join() === 'attached,refused',
    `phone=${outcome} data=${answers.join()}`
  )
  for (const socket of [ws, ...sockets]) {
    socket.terminate()
  }
  desktop.client.closeNow()
}

async function rollback(
  key: KeyLike,
  oldApp: string,
  restart: (old: boolean) => Promise<void>
): Promise<void> {
  const h = await pairedHost(key, ['a'])
  const before = await h.dial('a')
  record('S4 new version: admitted', before.outcome === 'admitted' && (await before.echo()))
  for (const [name, old] of [
    ['rolled back', true],
    ['rolled forward', false]
  ] as const) {
    const app = old ? oldApp : new URL('..', import.meta.url).pathname
    const { RELAY_PROTOCOL_LIMITS } = (await import(
      pathToFileURL(resolve(app, '../../packages/relay-contract/src/protocol-limits.ts')).href
    )) as { RELAY_PROTOCOL_LIMITS: { maxConnectionsPerHost: number } }
    const cap = RELAY_PROTOCOL_LIMITS.maxConnectionsPerHost
    await restart(old)
    const desktop = control(h.host, await mint(key, h.host.relayHostId))
    desktop.attach((await desktop.client.connect()).generation)
    const phones: Phone[] = []
    for (let i = 0; i < cap; i++) {
      phones.push(await h.dial('a'))
    }
    const forwards = await Promise.all(phones.map((p) => p.echo()))
    const over = await h.dial('a')
    record(
      `S4 ${name} (${old ? oldApp : 'this version'}) on the same storage: ${cap} admitted and forwarding, the next 4429`,
      forwards.every(Boolean) && over.outcome === 4429,
      `${phones.map((p) => p.outcome).join()} over=${over.outcome}`
    )
    for (const p of phones) {
      p.ws.terminate()
    }
    desktop.client.closeNow()
  }
}

async function main(): Promise<void> {
  // wrangler dev would read it over the vars this suite passes.
  const stray = [new URL('..', import.meta.url).pathname, process.env.SLOTS_OLD_APP]
    .flatMap((app) => (app ? [join(app, '.dev.vars')] : []))
    .filter(existsSync)
  if (stray.length > 0) {
    console.error(`Move these away first, they override this suite's settings: ${stray.join(', ')}`)
    process.exitCode = 1
    return
  }
  const { publicKey, privateKey } = await generateKeyPair('ES256', { extractable: true })
  const jwks = JSON.stringify({
    keys: [{ ...(await exportJWK(publicKey)), kid: 'mvp', alg: 'ES256', use: 'sig' }]
  })
  const app = new URL('..', import.meta.url).pathname
  const oldApp = process.env.SLOTS_OLD_APP
  const stateDir = mkdtempSync(join(tmpdir(), 'relay-edge-slots-'))
  let stop = await startEdge(app, 'test/slots-worker.ts', stateDir, jwks, true)
  try {
    await deadSockets(privateKey)
    await oneDataSocket(privateKey)
    if (oldApp) {
      await rollback(privateKey, oldApp, async (old) => {
        await stop()
        stop = await startEdge(
          old ? oldApp : app,
          old ? 'src/index.ts' : 'test/slots-worker.ts',
          stateDir,
          jwks,
          true
        )
      })
    }
  } catch (error) {
    console.error(error)
    console.error(
      log
        .split('\n')
        .filter((l) => /error|exception/i.test(l))
        .slice(-20)
        .join('\n')
    )
    process.exitCode = 1
  } finally {
    await stop()
    rmSync(stateDir, { recursive: true, force: true })
  }
  const failed = results.filter((r) => !r.ok)
  console.log(`\n${results.length - failed.length}/${results.length} passed`)
  if (failed.length > 0) {
    process.exitCode = 1
  }
}

void main().then(() => process.exit())
