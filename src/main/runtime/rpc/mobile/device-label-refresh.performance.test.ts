// Guards STA-25484 (introduced by #62161): a keyed phone reconnecting to refresh a generic
// display label must not perform synchronous registry disk I/O inline during registerDeviceKey,
// nor republish client-hosted browser rows or rebuild relay phone rosters on a label-only change.
import '../dispatch/testing/unused-default-rpc-methods.test-fixture'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import nacl from 'tweetnacl'
import WebSocket from 'ws'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { removeTreeSync } from '../../../../shared/file-write/windows-transient-lock-removal'
import { REGISTER_DEVICE_KEY_METHOD } from '../../../../shared/remote-runtime/pairing/device-key-capability'
import {
  encodeDeviceProofMessage,
  type DeviceProofPurpose
} from '../../../../shared/remote-runtime/pairing/device-key-proof'
import { OrcaRuntimeService } from '../../orca-runtime'
import { SimulatedMobileE2EEV2Peer } from '../../mobile-cloud-relay/testing/simulated-mobile-e2ee-v2-peer'
import type { MobileDesktopRelayHosts } from '../../mobile-desktop-relay/mobile-desktop-relay-hosts'
import { RelayedPhoneServers } from '../../mobile-desktop-relay/relayed-phone-servers'
import { PAIRING_METHODS } from '../methods/pairing/pairing'
import { DeviceRegistry } from '../server/pairing/device-registry'
import { DeviceRegistryWriter } from '../server/pairing/device-registry-disk-merge'
import { OrcaRuntimeRpcServer } from '../server/runtime-rpc'

const tempDirs: string[] = []

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const dir of tempDirs.splice(0)) {
    removeTreeSync(dir)
  }
})

function signProof(
  key: nacl.SignKeyPair,
  purpose: DeviceProofPurpose,
  transcriptHashB64: string
): string {
  const message = encodeDeviceProofMessage(purpose, Buffer.from(transcriptHashB64, 'base64'))
  return Buffer.from(nacl.sign.detached(message, key.secretKey)).toString('base64')
}

async function flushAsyncWork(): Promise<void> {
  await Promise.resolve()
  await new Promise<void>((resolve) => setImmediate(resolve))
  await new Promise<void>((resolve) => setImmediate(resolve))
}

async function openKeyedPhoneSocket(args: {
  endpoint: string
  hostPublicKeyB64: string
  deviceId: string
  key: nacl.SignKeyPair
}) {
  const ws = new WebSocket(args.endpoint)
  const queue: string[] = []
  let waiter: ((msg: string) => void) | null = null
  ws.on('message', (data) => {
    const text =
      typeof data === 'string'
        ? data
        : Buffer.isBuffer(data)
          ? data.toString('utf8')
          : Array.isArray(data)
            ? Buffer.concat(data).toString('utf8')
            : Buffer.from(data).toString('utf8')
    if (waiter) {
      const resolve = waiter
      waiter = null
      resolve(text)
    } else {
      queue.push(text)
    }
  })
  const nextMessage = (): Promise<string> =>
    queue.length > 0
      ? Promise.resolve(queue.shift()!)
      : new Promise<string>((resolve) => {
          waiter = resolve
        })

  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve())
    ws.once('error', reject)
  })

  const peer = new SimulatedMobileE2EEV2Peer(
    nacl.box.keyPair(),
    Buffer.from(args.hostPublicKeyB64, 'base64'),
    null
  )
  ws.send(JSON.stringify(peer.hello))
  const ready = JSON.parse(await nextMessage())
  expect(peer.acceptReady(ready)).toBe(true)

  const transcriptHashB64 = peer.transcriptHashB64
  ws.send(
    peer.sealText(
      JSON.stringify({
        type: 'e2ee_auth',
        v: 2,
        transcriptHashB64,
        deviceId: args.deviceId,
        deviceProofB64: signProof(args.key, 'auth', transcriptHashB64)
      })
    )
  )
  const authReply = JSON.parse(peer.openText(await nextMessage())!)
  expect(authReply).toMatchObject({ type: 'e2ee_authenticated' })

  const call = async (method: string, params: unknown) => {
    ws.send(
      peer.sealText(
        JSON.stringify({
          id: `req-${method}`,
          method,
          params
        })
      )
    )
    const opened = peer.openText(await nextMessage())
    if (!opened) {
      throw new Error('Failed to decrypt RPC reply')
    }
    const parsed: unknown = JSON.parse(opened)
    return parsed
  }

  return {
    transcriptHashB64,
    call,
    close: () =>
      new Promise<void>((resolve) => {
        if (ws.readyState === WebSocket.CLOSED) {
          resolve()
          return
        }
        ws.once('close', () => resolve())
        ws.close()
      })
  }
}

describe('phone reconnect label refresh performance contract', () => {
  it('defers registry disk I/O and skips browser-row and relay-roster fan-out on label-only refresh', async () => {
    const userDataPath = mkdtempSync(join(tmpdir(), 'orca-label-refresh-perf-'))
    tempDirs.push(userDataPath)

    // Pre-seed a keyed mobile device with a legacy date-shaped label and a recorded relayed server.
    const seedRegistry = new DeviceRegistry(userDataPath)
    const offer = seedRegistry.addDevice('Mobile 10/28/2026', 'mobile')
    const key = nacl.sign.keyPair()
    const publicKeyB64 = Buffer.from(key.publicKey).toString('base64')
    const fork = seedRegistry.forkDeviceKey(offer.deviceId, publicKeyB64, 'Mobile 10/28/2026')
    await new RelayedPhoneServers(userDataPath).set('env-1', true)

    const runtime = new OrcaRuntimeService()
    const server = new OrcaRuntimeRpcServer({
      runtime,
      methods: [...PAIRING_METHODS],
      userDataPath,
      enableWebSocket: true,
      wsPort: 0,
      pinnedBindHost: '127.0.0.1'
    })

    const relayResolve = vi.fn(async () => null)
    const relayHosts: MobileDesktopRelayHosts = {
      list: () => ({
        environments: [],
        statusByEnvironmentId: new Map(),
        sshTargetLabels: new Map(),
        sshConnectionStates: new Map()
      }),
      resolve: relayResolve,
      call: vi.fn(async () => ({
        id: '0',
        ok: false as const,
        error: { code: 'x', message: 'x' }
      })),
      hostsBrowserPage: () => false,
      onEnvironmentRetired: () => () => {},
      onStatusChanged: () => () => {},
      watchChanges: vi.fn()
    }
    server.setMobileDesktopRelayHosts(relayHosts)

    const uiPairedDevicesChanged = vi.fn()
    server.setOnPairedDevicesChanged(uiPairedDevicesChanged)
    const republishBrowserRows = vi.spyOn(runtime.parts.browser, 'republishClientHostedBrowserRows')

    await server.start()
    try {
      // Wait for startup's initial relay check so its async servers.list() read cannot land later.
      await vi.waitFor(() => expect(relayResolve).toHaveBeenCalledTimes(1))
      await flushAsyncWork()
      // Fake setTimeout/clearTimeout before the phone authenticates so the deferred sighting
      // flush timer and label-refresh coalescing are deterministic with no real waits.
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })

      const phone = await openKeyedPhoneSocket({
        endpoint: server.getWebSocketEndpoint()!,
        hostPublicKeyB64: server.getE2EEPublicKey()!,
        deviceId: fork.deviceId,
        key
      })
      try {
        const writeSpy = vi.spyOn(DeviceRegistryWriter.prototype, 'write')
        const writeAsyncSpy = vi.spyOn(DeviceRegistryWriter.prototype, 'writeAsync')
        const adoptSpy = vi.spyOn(DeviceRegistryWriter.prototype, 'adoptExternalEdits')
        republishBrowserRows.mockClear()
        relayResolve.mockClear()
        uiPairedDevicesChanged.mockClear()

        const response = await phone.call(REGISTER_DEVICE_KEY_METHOD, {
          devicePublicKeyB64: publicKeyB64,
          deviceProofB64: signProof(key, 'register', phone.transcriptHashB64),
          deviceLabel: 'iPhone'
        })
        expect(response).toMatchObject({ ok: true })
        await flushAsyncWork()

        // Inline during reconnect label refresh: zero sync registry writes, zero forced stats,
        // zero unrelated browser-row republications, zero relay roster checks, one UI refresh.
        const forcedAdoptCalls = adoptSpy.mock.calls.filter(([, opts]) => opts?.fresh === true)
        expect({
          writes: writeSpy.mock.calls.length,
          forcedAdopts: forcedAdoptCalls.length,
          browserRepublishes: republishBrowserRows.mock.calls.length,
          relayResolves: relayResolve.mock.calls.length,
          uiNotifications: uiPairedDevicesChanged.mock.calls.length
        }).toEqual({
          writes: 0,
          forcedAdopts: 0,
          browserRepublishes: 0,
          relayResolves: 0,
          uiNotifications: 1
        })
        expect(server.pairedDeviceName(fork.deviceId)).toBe('iPhone')

        // Coalesced deferred flush persists both the sighting and upgraded label in one async write without fan-out.
        vi.advanceTimersByTime(250)
        await vi.waitFor(() => {
          expect(writeAsyncSpy).toHaveBeenCalledTimes(1)
          expect(new DeviceRegistry(userDataPath).getDevice(fork.deviceId)?.name).toBe('iPhone')
        })
        expect(writeSpy).toHaveBeenCalledTimes(0)
        expect(republishBrowserRows).toHaveBeenCalledTimes(0)
        expect(relayResolve).toHaveBeenCalledTimes(0)
        expect(uiPairedDevicesChanged).toHaveBeenCalledTimes(1)

        // Structural changes (e.g. adding a runtime device) still republish browser rows and notify relay.
        const otherOffer = server.createPairingOffer({
          address: '127.0.0.1',
          scope: 'runtime',
          name: 'Other Mac'
        })
        expect(otherOffer.available).toBe(true)
        await flushAsyncWork()
        expect(republishBrowserRows).toHaveBeenCalledTimes(1)
        expect(relayResolve).toHaveBeenCalledTimes(1)
        expect(uiPairedDevicesChanged).toHaveBeenCalledTimes(2)
        writeSpy.mockClear()

        // A second monotonic upgrade after the sighting timer fired defers cleanly and flushes on server.stop().
        const secondResponse = await phone.call(REGISTER_DEVICE_KEY_METHOD, {
          devicePublicKeyB64: publicKeyB64,
          deviceProofB64: signProof(key, 'register', phone.transcriptHashB64),
          deviceLabel: "Alice's iPhone"
        })
        expect(secondResponse).toMatchObject({ ok: true })
        await flushAsyncWork()
        expect(writeSpy).toHaveBeenCalledTimes(0)
        expect(republishBrowserRows).toHaveBeenCalledTimes(1)
        expect(relayResolve).toHaveBeenCalledTimes(1)
        expect(uiPairedDevicesChanged).toHaveBeenCalledTimes(3)
        expect(server.pairedDeviceName(fork.deviceId)).toBe("Alice's iPhone")
        expect(new DeviceRegistry(userDataPath).getDevice(fork.deviceId)?.name).toBe('iPhone')
      } finally {
        vi.useRealTimers()
        await phone.close()
      }
    } finally {
      vi.useRealTimers()
      await server.stop()
    }
    expect(new DeviceRegistry(userDataPath).getDevice(fork.deviceId)?.name).toBe("Alice's iPhone")
  })
})
