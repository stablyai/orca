// Two real servers: a paired desktop/web client's terminal multiplex relayed by this desktop to its
// own WSL host, frames both ways on the client's binary channel, and no other socket's frames.
import '../rpc/dispatch/testing/unused-default-rpc-methods.test-fixture'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import {
  BinaryChannelOpcode,
  decodeBinaryChannelFrame,
  encodeBinaryChannelFrame,
  RUNTIME_BINARY_CHANNELS_CAPABILITY
} from '../../../shared/remote-runtime/protocol/runtime-binary-channel'
import { pairedRuntimeConnectionFromOffer } from '../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { sendRemoteRuntimeRequestOnOwnSocket } from '../../../shared/remote-runtime/requests/remote-runtime-request-own-socket'
import {
  decodeTerminalStreamFrame,
  encodeTerminalStreamFrame,
  encodeTerminalStreamJson,
  TerminalStreamOpcode,
  type TerminalStreamFrame
} from '../../../shared/terminal/stream/terminal-stream-protocol'
import { setAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { OrcaRuntimeService } from '../orca-runtime'
import { defineMethod, defineStreamingMethod } from '../rpc/core'
import { STATUS_METHODS } from '../rpc/methods/host-management/status'
import { PAIRING_METHODS } from '../rpc/methods/pairing/pairing'
import { TERMINAL_MULTIPLEX_METHODS } from '../rpc/methods/terminal/terminal-multiplex-method'
import { OrcaRuntimeRpcServer } from '../rpc/server/runtime-rpc'
import type { MobileDesktopRelayHosts } from './mobile-desktop-relay-hosts'
import { connectPhone, pair, TARGET } from './mobile-desktop-relay-phone.test-fixture'

// The host is this desktop's own WSL orcad, so it mints the client's runtime child.
vi.mock('../rpc/server/pairing/wsl-orcad-runtime-children', () => ({
  hostsRuntimeChildren: () => true
}))

// The relaying desktop names its installation from userData when it syncs delegated devices.
const userData = mkdtempSync(join(tmpdir(), 'orca-relayed-lanes-app-'))
setAppEnvironment({
  getPath: () => userData,
  getAppPath: () => userData,
  getVersion: () => '0.0.0',
  isPackaged: () => false,
  onWillQuit: () => {},
  exit: () => {},
  getAppMetrics: () => []
})

let echoLaneStarts = 0
const STREAM = 5
const CHANNEL = 3

// Echoes each frame on stream 5 back as output, as a terminal answers its input.
const ECHO_LANE = defineStreamingMethod({
  name: 'test.echoLane',
  permission: 'workspace',
  share: 'not-shared',
  params: null,
  handler: async (_params, { registerBinaryStreamHandler, sendBinary, signal }, emit) => {
    echoLaneStarts += 1
    registerBinaryStreamHandler!(STREAM, (frame) => {
      sendBinary!(encodeTerminalStreamFrame({ ...frame, opcode: TerminalStreamOpcode.Output }))
    })
    emit({ type: 'ready' })
    await new Promise((resolve) => signal?.addEventListener('abort', resolve, { once: true }))
  }
})

// The desktop's update policy may answer this itself, so the host never sees it.
const UPDATER_CHECK = defineMethod({
  name: 'updater.check',
  permission: 'workspace',
  share: 'not-shared',
  params: null,
  handler: () => ({ checked: 'by-host' })
})

const terminalFrame = (opcode: TerminalStreamOpcode, payload: Uint8Array, streamId = STREAM) =>
  encodeTerminalStreamFrame({ opcode, streamId, seq: 0, payload })
const onChannel = (frame: Uint8Array, channel = CHANNEL) =>
  encodeBinaryChannelFrame({ opcode: BinaryChannelOpcode.Data, channel, payload: frame })

describe('relayed binary lanes: client -> desktop -> WSL host', () => {
  const cleanups: (() => Promise<void> | void)[] = []
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).toReversed()) {
      await cleanup()
    }
  })

  async function startServer() {
    const server = new OrcaRuntimeRpcServer({
      runtime: new OrcaRuntimeService(),
      userDataPath: mkdtempSync(join(tmpdir(), 'orca-relayed-lanes-')),
      methods: [
        ...STATUS_METHODS,
        ...PAIRING_METHODS,
        ...TERMINAL_MULTIPLEX_METHODS,
        ECHO_LANE,
        UPDATER_CHECK
      ],
      enableWebSocket: true,
      wsPort: 0
    })
    await server.start()
    cleanups.push(() => server.stop())
    return server
  }

  async function startTopology(ownsHost: () => Promise<void> = async () => {}) {
    const host = await startServer()
    const desktop = await startServer()
    const pairing = pair(host, 'runtime', 'Windows desktop')
    const hosts: MobileDesktopRelayHosts = {
      list: () => ({
        environments: [],
        statusByEnvironmentId: new Map(),
        sshTargetLabels: new Map(),
        sshConnectionStates: new Map()
      }),
      isOwnWslHost: async (environmentId) => (await ownsHost(), environmentId === 'env-1'),
      resolve: async (environmentId) =>
        environmentId === 'env-1' ? { environmentId, fence: pairing.endpoint, pairing } : null,
      call: (_host, method, params) =>
        sendRemoteRuntimeRequestOnOwnSocket(
          pairedRuntimeConnectionFromOffer(pairing),
          method,
          params,
          5_000
        ),
      enforceUpdaterPolicy: async () => ({
        kind: 'respond' as const,
        response: {
          id: 'policy',
          ok: true as const,
          result: { checked: 'by-policy' },
          _meta: { runtimeId: 'desktop' }
        }
      }),
      hostsBrowserPage: () => false,
      onEnvironmentRetired: () => () => {},
      onStatusChanged: () => () => {},
      watchChanges: () => ({ close: () => {}, current: () => true })
    }
    desktop.setMobileDesktopRelayHosts(hosts)
    // What the host's own router is handed, per frame, on any connection.
    const atHost: TerminalStreamFrame[] = []
    const router = host['binaryMessageRouter']
    const dispatch = router.dispatch.bind(router)
    vi.spyOn(router, 'dispatch').mockImplementation((connectionId, bytes) => {
      const frame = decodeTerminalStreamFrame(bytes)
      if (frame) {
        atHost.push(frame)
      }
      dispatch(connectionId, bytes)
    })
    const client = (name: string) =>
      connectPhone(desktop, name, cleanups, {
        scope: 'runtime',
        clientCapabilities: [RUNTIME_BINARY_CHANNELS_CAPABILITY]
      })
    const relayLinks = () => [...desktop['mobileDesktopRelay']!['links'].values()]
    return { desktop, atHost, client, relayLinks }
  }

  const ready = (frame: Record<string, unknown>) =>
    z.object({ result: z.object({ type: z.literal('ready') }) }).safeParse(frame).success

  it('relays a client terminal multiplex: create, input and resize reach the host on its channel', async () => {
    const { atHost, client } = await startTopology()
    const laptop = await client('Laptop')
    laptop.send('mux', 'terminal.multiplex', {}, TARGET, undefined, undefined, {
      binaryChannel: CHANNEL
    })
    await laptop.next('mux', ready)

    const subscribe = encodeTerminalStreamJson({
      terminal: 'term-unknown',
      streamId: STREAM,
      client: { id: laptop.token, type: 'desktop' }
    })
    laptop.sendBinary(onChannel(terminalFrame(TerminalStreamOpcode.Subscribe, subscribe, 0)))
    laptop.sendBinary(onChannel(terminalFrame(TerminalStreamOpcode.Input, Uint8Array.of(0x61))))
    const viewport = encodeTerminalStreamJson({ cols: 100, rows: 30 })
    laptop.sendBinary(onChannel(terminalFrame(TerminalStreamOpcode.Resize, viewport)))

    await vi.waitFor(() =>
      expect(atHost.map((frame) => [frame.opcode, frame.streamId])).toEqual([
        [TerminalStreamOpcode.Subscribe, 0],
        [TerminalStreamOpcode.Input, STREAM],
        [TerminalStreamOpcode.Resize, STREAM]
      ])
    )
  })

  it('brings the host’s output back on the client’s channel, and no other socket’s frames go up', async () => {
    const { atHost, client } = await startTopology()
    const laptop = await client('Laptop')
    const other = await client('Other laptop')
    laptop.send('echo', 'test.echoLane', null, TARGET, undefined, undefined, {
      binaryChannel: CHANNEL
    })
    await laptop.next('echo', ready)

    // Another client's socket naming the same channel number reaches nothing on the host.
    other.sendBinary(onChannel(terminalFrame(TerminalStreamOpcode.Input, Uint8Array.of(0x78))))
    laptop.sendBinary(onChannel(terminalFrame(TerminalStreamOpcode.Input, Uint8Array.of(0x79))))

    await vi.waitFor(() => {
      const echoed = laptop.binaries
        .map((bytes) => decodeBinaryChannelFrame(bytes))
        .filter((frame) => frame?.channel === CHANNEL)
        .map((frame) => decodeTerminalStreamFrame(frame!.payload))
      expect(echoed).toMatchObject([{ opcode: TerminalStreamOpcode.Output, streamId: STREAM }])
      expect(echoed[0]!.payload).toEqual(Uint8Array.of(0x79))
    })
    expect(atHost.map((frame) => frame.payload[0])).toEqual([0x79])
    expect(other.binaries).toEqual([])
  })

  it('refuses a binary-driven call without a channel, and every phone’s, before opening a link', async () => {
    const { desktop, client } = await startTopology()
    const laptop = await client('Laptop')
    laptop.send('bare', 'terminal.multiplex', {})
    expect(await laptop.next('bare')).toMatchObject({ ok: false, error: { code: 'forbidden' } })
    const phone = await connectPhone(desktop, 'Pixel', cleanups)
    phone.send('phone', 'terminal.multiplex', {}, TARGET, undefined, undefined, {
      binaryChannel: CHANNEL
    })
    expect(await phone.next('phone')).toMatchObject({ ok: false, error: { code: 'forbidden' } })
  })

  it('releases the channel of a request the desktop answered itself, never sending it up', async () => {
    const { client, relayLinks } = await startTopology()
    const laptop = await client('Laptop')
    laptop.send('check', 'updater.check', null, TARGET, undefined, undefined, {
      binaryChannel: CHANNEL
    })
    expect(await laptop.next('check')).toMatchObject({ ok: true, result: { checked: 'by-policy' } })
    await vi.waitFor(() => expect(relayLinks().map((link) => link.channels.size)).toEqual([0]))
  })

  it('never sends up a call whose channel the client closed before its lane was claimed', async () => {
    let admitting!: () => void
    const reachedAdmission = new Promise<void>((resolve) => (admitting = resolve))
    let admit!: () => void
    const admitted = new Promise<void>((resolve) => (admit = resolve))
    const { client, relayLinks } = await startTopology(() => (admitting(), admitted))
    const laptop = await client('Laptop')
    echoLaneStarts = 0
    laptop.send('dropped', 'test.echoLane', null, TARGET, undefined, undefined, {
      binaryChannel: CHANNEL
    })
    await reachedAdmission
    laptop.sendBinary(
      encodeBinaryChannelFrame({
        opcode: BinaryChannelOpcode.Close,
        channel: CHANNEL,
        payload: new Uint8Array()
      })
    )
    // A local call answered after it proves the desktop handled the Close before admission ends.
    laptop.send('after-close', 'status.get', null, null)
    await laptop.next('after-close')
    admit()

    laptop.send('kept', 'test.echoLane', null, TARGET, undefined, undefined, {
      binaryChannel: CHANNEL + 1
    })
    await laptop.next('kept', ready)
    expect(echoLaneStarts).toBe(1)
    expect(relayLinks().map((link) => [...link.channels])).toEqual([[CHANNEL + 1]])
    expect(laptop.frames.some((frame) => frame.id === 'dropped')).toBe(false)
  })

  it('opens no link for a client whose socket closed while its call was admitted', async () => {
    let admitting!: () => void
    const reachedAdmission = new Promise<void>((resolve) => (admitting = resolve))
    let admit!: () => void
    const admitted = new Promise<void>((resolve) => (admit = resolve))
    const { desktop, client, relayLinks } = await startTopology(() => (admitting(), admitted))
    const relay = desktop['mobileDesktopRelay']!
    const forward = vi.spyOn(relay, 'forward')
    const closed = vi.spyOn(relay, 'closePhoneConnection')
    const laptop = await client('Laptop')
    laptop.send('orphan', 'test.echoLane', null, TARGET, undefined, undefined, {
      binaryChannel: CHANNEL
    })
    await reachedAdmission
    laptop.close()
    await vi.waitFor(() => expect(closed).toHaveBeenCalled())
    admit()

    await vi.waitFor(() => expect(forward).toHaveBeenCalled())
    await forward.mock.results[0]!.value
    expect(relayLinks()).toEqual([])
  })
})
