// A paired client that follows a WSL host (QA: a Mac relayed to it) ends and reopens its streams,
// each on a binary channel of its passive control socket. Ending one is no use of the host, or a
// client whose streams churn would keep the host from ever idling; channel data still is.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { parsePairingCode } from '../../../../shared/remote-runtime/pairing/pairing'
import { pairedRuntimeConnectionFromOffer } from '../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { RemoteRuntimeSharedControlConnection } from '../../../../shared/remote-runtime/control/remote-runtime-shared-control-connection'
import { IDLE_PASSIVE_CONTROL_CLIENT_CAPABILITY } from '../../../../shared/remote-runtime/protocol/orcad-runtime-capabilities'
import { defineStreamingMethod } from '../core'
import { STATUS_METHODS } from '../methods/host-management/status'
import { OrcaRuntimeService } from '../../orca-runtime'
import { OrcaRuntimeRpcServer } from './runtime-rpc'

const METHODS = [
  ...STATUS_METHODS,
  defineStreamingMethod({
    name: 'test.watch',
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: (_params, { signal }, emit) =>
      new Promise<void>((resolve) => {
        emit({ watching: true })
        signal?.addEventListener('abort', () => resolve())
      })
  })
]

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
})

it('does not count a passive socket’s channel Close as use, but counts its channel data', async () => {
  const userDataPath = mkdtempSync(join(tmpdir(), 'orca-idle-channel-close-'))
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
  const offer = server.createPairingOffer({ address: '127.0.0.1', scope: 'runtime', name: 'Mac' })
  if (!offer.available) {
    throw new Error('WebSocket pairing unavailable')
  }
  const client = new RemoteRuntimeSharedControlConnection(
    pairedRuntimeConnectionFromOffer(parsePairingCode(offer.pairingUrl)!),
    { clientCapabilities: [IDLE_PASSIVE_CONTROL_CLIENT_CAPABILITY], binaryChannels: true }
  )
  cleanups.push(() => client.close())
  expect((await client.request('status.get', { probe: true }, 5_000)).ok).toBe(true)

  const open = async () => {
    const watching = Promise.withResolvers<void>()
    const stream = await client.subscribe(
      'test.watch',
      null,
      5_000,
      {
        onResponse: () => watching.resolve(),
        onError: () => {}
      },
      undefined,
      { binaryChannel: true }
    )
    await watching.promise
    return stream
  }
  const first = await open()
  const quiet = server.readClientActivity().lastRequestAt
  // Ended and reopened on a timer, as the client's streams churned in QA.
  first.close()
  // The reopen's own answer comes after the host read the Close sent before it on this socket.
  const second = await open()
  expect(server.readClientActivity().lastRequestAt).toBe(quiet)

  // Data on a channel (terminal input, an upload) is still a person's use.
  expect(second.sendBinary?.(new Uint8Array([1, 2, 3]))).toBe(true)
  await vi.waitFor(() => expect(server.readClientActivity().lastRequestAt).toBeGreaterThan(quiet))
  second.close()
})
