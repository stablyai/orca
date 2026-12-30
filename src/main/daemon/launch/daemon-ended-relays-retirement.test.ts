// A stale daemon holding only ended agents, stopped through a real server and connection (#57828).
import { rm } from 'node:fs/promises'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createRelayCensusDaemon } from '../../orcad/daemon/orcad-relay-census.test-fixture'
import type { ProviderRelayListResult } from '../protocol/daemon-provider-relay-protocol'
import type * as RelayHostModule from '../provider-relay/provider-relay-host'
import { PROTOCOL_VERSION } from '../protocol/daemon-protocol-version'
import type { ListSessionsResult, ShutdownIfIdleResult } from '../protocol/daemon-rpc-contract'
import { createPtySubprocess } from '../pty-subprocess/pty-subprocess'
import { DaemonClient } from '../transport/client/daemon-client'
import { getDaemonPidPath, getDaemonSocketPath, getDaemonTokenPath } from './daemon-spawner'
import { stopStaleDaemonRunningNothing } from './daemon-stale-ended-agents-stop'

// Windows holds agents only with the native job addon, which a test run may not have built.
vi.mock('../provider-relay/provider-relay-host', async (importOriginal) => {
  const { ProviderRelayHost } = await importOriginal<typeof RelayHostModule>()
  return {
    ProviderRelayHost: class extends ProviderRelayHost {
      constructor(options: ConstructorParameters<typeof ProviderRelayHost>[0]) {
        super({ ...options, platform: 'linux' })
      }
    }
  }
})

let fixture: Awaited<ReturnType<typeof createRelayCensusDaemon>>
let daemon: Awaited<ReturnType<typeof fixture.start>>
let otherApp: DaemonClient

beforeEach(async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  fixture = await createRelayCensusDaemon(PROTOCOL_VERSION, (opts) => createPtySubprocess(opts))
  daemon = await fixture.start()
  otherApp = new DaemonClient({
    socketPath: getDaemonSocketPath(fixture.dir, PROTOCOL_VERSION),
    tokenPath: getDaemonTokenPath(fixture.dir, PROTOCOL_VERSION),
    protocolVersion: PROTOCOL_VERSION
  })
})

afterEach(async () => {
  vi.restoreAllMocks()
  otherApp.disconnect()
  await fixture.remove()
})

const listRelays = async () =>
  (await daemon.client.request<ProviderRelayListResult>('relayList', {})).relays

const stop = (options: { isCanceled?: () => boolean; onStopAccepted?: () => void } = {}) =>
  stopStaleDaemonRunningNothing(fixture.dir, daemon.client.getDaemonIdentity(), {
    ...options,
    adoptionClient: daemon.client
  })

/** An agent that exited by itself after the app took its output and left. */
async function holdEndedAgent(): Promise<void> {
  const { relayId, write, exit, endOutput } = await daemon.spawn('ended')
  await daemon.client.request('relayAttach', { relayId, fromSeq: 0 })
  write('{"type":"done"}\n')
  await vi.waitFor(async () => expect(await listRelays()).toMatchObject([{ relayId, nextSeq: 2 }]))
  await daemon.client.request('relayAck', { relayId, seq: 1 })
  await daemon.client.request('relayDetach', { relayId })
  exit()
  endOutput()
  await vi.waitFor(async () =>
    expect(await listRelays()).toMatchObject([{ relayId, ackedSeq: 1, outputEnded: true }])
  )
}

/** An agent whose close could not prove its process tree gone, so the daemon holds it for good. */
async function holdUnclosableAgent(): Promise<void> {
  const { relayId } = await daemon.spawn('unclosable', 'unverifiable')
  await daemon.client.request('relayClose', { relayId })
  await vi.waitFor(async () =>
    expect(await listRelays()).toMatchObject([
      { relayId, treeCloseUnproven: true, outputEnded: true }
    ])
  )
}

it('closes an ended agent, after which the daemon retires by itself', async () => {
  await holdEndedAgent()
  // The fixture's made-up record would never read as an exited process; a real daemon removes its own.
  await rm(getDaemonPidPath(fixture.dir, PROTOCOL_VERSION))
  const onStopAccepted = vi.fn()
  expect(await stop({ onStopAccepted })).toBe(true)
  await daemon.idled
  expect(onStopAccepted).toHaveBeenCalledTimes(1)
})

it('shuts down a daemon that refuses to retire over an agent it can never close', async () => {
  await holdUnclosableAgent()
  expect(await daemon.client.request<ShutdownIfIdleResult>('shutdownIfIdle', {})).toMatchObject({
    retiring: false
  })
  const onStopAccepted = vi.fn()
  expect(await stop({ onStopAccepted })).toBe(true)
  expect(onStopAccepted).toHaveBeenCalledTimes(1)
})

it('keeps a terminal another app opens once the daemon refused to retire', async () => {
  await holdUnclosableAgent()
  const request = daemon.client.request.bind(daemon.client)
  vi.spyOn(daemon.client, 'request').mockImplementation(async (type, payload, timeout, signal) => {
    const answer = await request(type, payload, timeout, signal)
    if (type === 'shutdownIfIdle' && !otherApp.isConnected()) {
      await otherApp.ensureConnectedWithin(3_000)
      await otherApp.request('createOrAttach', { sessionId: 'new', cols: 80, rows: 24 })
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the real answer, passed through.
    return answer as never
  })

  expect(await stop()).toBe(false)
  const { sessions } = await otherApp.request<ListSessionsResult>('listSessions', undefined)
  expect(sessions).toMatchObject([{ sessionId: 'new', isAlive: true }])
})

it.each([
  { during: 'relayList', relaysLeft: 1 },
  { during: 'relayClose', relaysLeft: 0 }
])('leaves the daemon running when canceled during $during', async ({ during, relaysLeft }) => {
  await holdEndedAgent()
  let isCanceled = false
  const request = daemon.client.request.bind(daemon.client)
  vi.spyOn(daemon.client, 'request').mockImplementation(async (type, payload, timeout, signal) => {
    const answer = await request(type, payload, timeout, signal)
    isCanceled ||= type === during
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the real answer, passed through.
    return answer as never
  })

  expect(await stop({ isCanceled: () => isCanceled })).toBe(false)
  await otherApp.ensureConnectedWithin(3_000)
  const { relays } = await otherApp.request<ProviderRelayListResult>('relayList', {})
  expect(relays).toHaveLength(relaysLeft)
})
