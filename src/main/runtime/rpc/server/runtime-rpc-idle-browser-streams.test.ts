// E9: a desktop's browser-host lease on its WSL host stays attached for as long as the app runs, so
// it must not hold that host awake; a person's screencast or browser tunnel must, while it is open.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { parsePairingCode } from '../../../../shared/remote-runtime/pairing/pairing'
import { pairedRuntimeConnectionFromOffer } from '../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { IDLE_PASSIVE_CONTROL_CLIENT_CAPABILITY } from '../../../../shared/remote-runtime/protocol/orcad-runtime-capabilities'
import { subscribeRemoteRuntimeTransport } from '../../../../shared/remote-runtime/requests/remote-runtime-subscription-transport'
import type { RemoteRuntimeTransportSubscription } from '../../../../shared/remote-runtime/requests/remote-runtime-subscription-contract'
import { defineMethod, defineStreamingMethod } from '../core'
import { STATUS_METHODS } from '../methods/host-management/status'
import { OrcaRuntimeService } from '../../orca-runtime'
import { OrcaRuntimeRpcServer } from './runtime-rpc'
import { browserHostLeaseIdleCapabilities } from '../../../browser/client-hosts/leases/browser-host-lease-idle-stop'

const stream = (name: string) =>
  defineStreamingMethod({
    name,
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: (_params, { signal }, emit) =>
      new Promise<void>((resolve) => {
        emit({ open: true })
        signal?.addEventListener('abort', () => resolve())
      })
  })
const METHODS = [
  ...STATUS_METHODS,
  stream('browser.clientHost.attach'),
  stream('browser.screencast'),
  stream('network.browserTunnel'),
  defineMethod({
    name: 'browser.clientHost.commandResult',
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: async () => ({ ok: true })
  })
]

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
})

async function startHost() {
  const userDataPath = mkdtempSync(join(tmpdir(), 'orca-idle-browser-streams-'))
  const server = new OrcaRuntimeRpcServer({
    runtime: new OrcaRuntimeService(),
    userDataPath,
    enableWebSocket: true,
    wsPort: 0,
    methods: METHODS
  })
  await server.start()
  cleanups.push(async () => {
    await server.stop().catch(() => {})
    rmSync(userDataPath, { recursive: true, force: true })
  })
  const offer = server.createPairingOffer({ address: '127.0.0.1', scope: 'runtime', name: 'Desk' })
  if (!offer.available) {
    throw new Error('WebSocket pairing unavailable')
  }
  const connection = pairedRuntimeConnectionFromOffer(parsePairingCode(offer.pairingUrl)!)
  const open = async (
    method: string,
    clientCapabilities: string[]
  ): Promise<RemoteRuntimeTransportSubscription> => {
    const opened = Promise.withResolvers<void>()
    const subscription = await subscribeRemoteRuntimeTransport(
      connection,
      method,
      null,
      5_000,
      { onResponse: () => opened.resolve(), onError: () => {}, onClose: () => {} },
      { clientCapabilities }
    )
    cleanups.push(() => subscription.close())
    await opened.promise
    return subscription
  }
  return { server, open }
}

it('lets a WSL host idle with its browser-host lease attached, but counts the lease’s real work', async () => {
  const { server, open } = await startHost()
  const lease = await open(
    'browser.clientHost.attach',
    browserHostLeaseIdleCapabilities('wsl:ubuntu')
  )
  const quiet = server.readClientActivity()
  expect(quiet).toMatchObject({ openConnections: 0, requestsInFlight: 0 })

  // A page command's result on the lease socket is use.
  const result = await lease.sendRequest!('browser.clientHost.commandResult', null, 5_000)
  expect(result.ok).toBe(true)
  expect(server.readClientActivity().lastRequestAt).toBeGreaterThan(quiet.lastRequestAt)
})

it('holds a WSL host while a relayed screencast or browser tunnel is open, and not after', async () => {
  const { server, open } = await startHost()
  // A relayed link's socket is always a passive control socket (relayedLinkCapabilities).
  const passive = [IDLE_PASSIVE_CONTROL_CLIENT_CAPABILITY]
  const screencast = await open('browser.screencast', passive)
  const tunnel = await open('network.browserTunnel', passive)
  expect(server.readClientActivity()).toMatchObject({ openConnections: 0, requestsInFlight: 2 })
  screencast.close()
  tunnel.close()
  await vi.waitFor(() => expect(server.readClientActivity().requestsInFlight).toBe(0))
})
