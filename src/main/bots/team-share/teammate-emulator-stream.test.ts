// A teammate streams the host's simulator as a paired desktop does: `emulator.attach` on the host, then
// a forward of each port it answered. Their forward reaches those ports alone, their attach opens
// nothing in the owner's window, and both people watch and drive the one simulator: a pane that closes
// stops it only once no one else watches: a desktop that still holds a stream connection.
import { randomUUID } from 'node:crypto'
import { createServer, type Server, type Socket } from 'node:net'
import { afterEach, expect, it } from 'vitest'
import { z } from 'zod'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { DEFAULT_RPC_DISPATCH_CONFIG } from '../../runtime/rpc/methods/eager-rpc-method-registry'
import type { EmulatorBridge } from '../../emulator/emulator-bridge'
import type { EmulatorSessionInfo } from '../../emulator/emulator-types'
import { NETWORK_PORT_FORWARD_RUNTIME_CAPABILITY } from '../../../shared/remote-runtime/protocol/workspace-ports-runtime-capabilities'
import {
  BrowserNetworkTunnelOpcode,
  decodeBrowserNetworkTunnelFrame,
  encodeBrowserNetworkTunnelFrame,
  encodeBrowserNetworkTunnelOpen
} from '../../../shared/browser/network/tunnels/browser-network-tunnel-protocol'
import { openForwardConnections } from '../../runtime/rpc/methods/workspace-ports/paired-forward-connections'
import { ownerUntouchedBy } from './owner-untouched-by.test-support'
import { OTHER, rig, settleTeammateRig, SCOPE } from './teammate-tabs.test-support'

const servers: Server[] = []
const sockets: Socket[] = []
afterEach(async () => {
  sockets.splice(0).forEach((socket) => socket.destroy())
  await Promise.all(servers.splice(0).map((server) => new Promise((done) => server.close(done))))
  await settleTeammateRig()
})

/** A service on this host's loopback that counts the connections it accepts and keeps them open, as
 *  a simulator's stream does. */
async function hostService(): Promise<{ port: number; accepted: () => number }> {
  let accepted = 0
  const server = createServer((socket) => {
    accepted += 1
    sockets.push(socket)
  })
  servers.push(server)
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const address = server.address()
  return {
    port: typeof address === 'object' && address ? address.port : 0,
    accepted: () => accepted
  }
}

/** The host's one simulator, its picture and touch input served by a helper on host loopback. */
async function simulatorOnTheHost(r: Awaited<ReturnType<typeof rig>>) {
  const helper = await hostService()
  const info: EmulatorSessionInfo = {
    deviceUdid: 'SIM-1',
    streamUrl: `http://127.0.0.1:${helper.port}/stream.mjpeg`,
    wsUrl: `ws://127.0.0.1:${helper.port}/ws`,
    backend: 'ios',
    streamCodec: 'mjpeg'
  }
  const active = new Map<string, EmulatorSessionInfo>()
  const stopped: string[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a fake of only the bridge calls attach and a pane's shutdown make.
  const bridge = {
    getActiveForWorktree: (worktreeId?: string) => (worktreeId && active.get(worktreeId)) || null,
    getReusableActiveForWorktree: async (worktreeId: string) => active.get(worktreeId) ?? null,
    listAllDevices: async () => [
      { id: 'SIM-1', name: 'iPhone 16', backend: 'ios', state: 'booted', isAvailable: true }
    ],
    isDeviceOccupiedByOther: () => false,
    onSessionGone: () => {},
    occupancy: { holdDevice: async (device: string) => ({ device, release: () => {} }) },
    stopActiveForSwitch: async () => null,
    acquireHelperForDevice: async () => ({ info, release: async () => {} }),
    registerActiveEmulator: (worktreeId: string, session: EmulatorSessionInfo) =>
      void active.set(worktreeId, session),
    shutdownActiveManagedForWorktree: async (worktreeId: string) => {
      stopped.push(worktreeId)
      active.delete(worktreeId)
      return info.deviceUdid
    }
  } as unknown as EmulatorBridge
  r.runtime.setEmulatorBridge(bridge)
  return { helper, stopped }
}

const Reply = z.looseObject({
  ok: z.boolean(),
  result: z.looseObject({ type: z.string(), tunnelGeneration: z.number() }).optional()
})

function desktops(r: Awaited<ReturnType<typeof rig>>) {
  const dispatcher = new RpcDispatcher({ runtime: r.runtime, ...DEFAULT_RPC_DISPATCH_CONFIG })
  const context = (deviceId: string) => ({
    pairedDeviceId: deviceId,
    connectionId: `socket-${deviceId}`,
    clientKind: 'runtime' as const,
    clientCapabilities: [NETWORK_PORT_FORWARD_RUNTIME_CAPABILITY],
    callerScope: deviceId.startsWith('mate-')
      ? SCOPE
      : deviceId.startsWith('other-')
        ? { ...SCOPE, ...OTHER }
        : { kind: 'runtime-paired' as const, grants: [] }
  })
  const call = async (deviceId: string, method: string, params: unknown) => {
    const reply = await dispatcher.dispatch(
      { id: `${method}-${randomUUID()}`, authToken: '', method, params },
      context(deviceId)
    )
    expect(reply, JSON.stringify(reply)).toMatchObject({ ok: true })
    return reply
  }
  /** One connection through the device's forward to a host port, as its desktop's local port opens
   *  one, held open until `close` (its pane going): the host's answer to its Open. */
  const open = async (
    deviceId: string,
    port: number
  ): Promise<{ answer: 'opened' | 'refused'; close: () => Promise<void> }> => {
    const sent: Uint8Array[] = []
    let deliver: ((bytes: Uint8Array) => void) | null = null
    let ready: number | null = null
    const abort = new AbortController()
    void dispatcher.dispatchStreaming(
      { id: `forward-${randomUUID()}`, authToken: '', method: 'network.portForward', params: {} },
      (raw) => {
        const reply = Reply.parse(JSON.parse(raw))
        if (reply.result?.type === 'ready') {
          ready = reply.result.tunnelGeneration
        }
      },
      {
        ...context(deviceId),
        connectionId: `forward-socket-${deviceId}-${randomUUID()}`,
        signal: abort.signal,
        sendBinary: (bytes: Uint8Array) => (sent.push(bytes), true),
        registerBinaryMessageHandler: (handler: (bytes: Uint8Array) => void) => {
          deliver = handler
          return () => {}
        }
      }
    )
    const close = async (): Promise<void> => {
      const held = openForwardConnections(deviceId, port)
      abort.abort()
      await expect.poll(() => openForwardConnections(deviceId, port)).toBe(Math.max(0, held - 1))
    }
    try {
      await expect.poll(() => ready).not.toBeNull()
      deliver!(
        encodeBrowserNetworkTunnelFrame({
          opcode: BrowserNetworkTunnelOpcode.Open,
          tunnelGeneration: ready!,
          streamId: 1,
          payload: encodeBrowserNetworkTunnelOpen({ host: '127.0.0.1', port })
        })
      )
      const answer = async () =>
        sent
          .map((bytes) => decodeBrowserNetworkTunnelFrame(bytes)?.opcode)
          .find(
            (opcode) =>
              opcode === BrowserNetworkTunnelOpcode.Opened ||
              opcode === BrowserNetworkTunnelOpcode.Error
          )
      await expect.poll(answer).toBeDefined()
      return {
        answer: (await answer()) === BrowserNetworkTunnelOpcode.Opened ? 'opened' : 'refused',
        close
      }
    } catch (error) {
      abort.abort()
      throw error
    }
  }
  /** One connection's answer, closed again. */
  const forward = async (deviceId: string, port: number): Promise<'opened' | 'refused'> => {
    const connection = await open(deviceId, port)
    await connection.close()
    return connection.answer
  }
  const closePane = (deviceId: string, worktree: string) =>
    call(deviceId, 'emulator.shutdown', { worktree, managedOnly: true, activeDevice: 'SIM-1' })
  /** The device's socket to the host closes (its app quit or lost the network). */
  const disconnect = (deviceId: string) =>
    r.runtime.cleanupSubscriptionsForConnection(context(deviceId).connectionId)
  return { call, open, forward, closePane, disconnect }
}

it('streams the host’s simulator to a teammate, opening nothing in the owner’s window', async () => {
  const r = await rig()
  const { helper } = await simulatorOnTheHost(r)
  const { call, forward } = desktops(r)
  // The owner's window is open, so anything the attach sent it would land there.
  r.runtime.attachWindow(1)

  await ownerUntouchedBy(
    r,
    async () => {
      const autoAttachCalls: unknown[][] = []
      const previousNotifier = r.runtime['notifier']!
      r.runtime.setNotifier({
        ...previousNotifier,
        emulatorAutoAttach: (worktreeId: string, info: EmulatorSessionInfo, openTab?: boolean) => {
          autoAttachCalls.push([worktreeId, info, openTab])
          return previousNotifier.emulatorAutoAttach?.(worktreeId, info, openTab)
        }
      })
      const attached = await call('mate-desk', 'emulator.attach', {
        worktree: r.home,
        backend: 'ios',
        focus: true
      })
      expect(attached).toMatchObject({
        result: { attached: true, info: { deviceUdid: 'SIM-1' } }
      })
      // Only the session, for a pane the owner already shows; no tab opens and nothing focuses.
      expect(autoAttachCalls).toEqual([
        [r.home, expect.objectContaining({ deviceUdid: 'SIM-1' }), false]
      ])
      expect(await forward('mate-desk', helper.port)).toBe('opened')
    },
    { shownPaneFacts: ['emulatorAutoAttach'] }
  )
  await expect.poll(helper.accepted).toBe(1)
})

it('refuses a teammate’s forward of any host port but their simulator’s', async () => {
  const r = await rig()
  const { helper } = await simulatorOnTheHost(r)
  const unrelated = await hostService()
  const { call, forward } = desktops(r)

  // Before their attach, not even the simulator's port.
  expect(await forward('mate-desk', helper.port)).toBe('refused')
  await call('mate-desk', 'emulator.attach', { worktree: r.home, backend: 'ios' })
  expect(await forward('mate-desk', unrelated.port)).toBe('refused')
  // Another person's attach opens nothing for this one.
  await call('owner-desk', 'emulator.attach', { worktree: r.home, backend: 'ios' })
  expect(await forward('other-desk', helper.port)).toBe('refused')
  // The owner's desktop forwards as it always did.
  expect(await forward('owner-desk', unrelated.port)).toBe('opened')
  await expect.poll(unrelated.accepted).toBe(1)
  expect(helper.accepted()).toBe(0)
})

it('keeps the one simulator streaming to whoever still watches when the other closes their pane', async () => {
  const r = await rig()
  const { helper, stopped } = await simulatorOnTheHost(r)
  const { call, open, forward, closePane } = desktops(r)

  await call('owner-desk', 'emulator.attach', { worktree: r.home, backend: 'ios' })
  const ownerStream = await open('owner-desk', helper.port)
  await call('mate-desk', 'emulator.attach', { worktree: r.home, backend: 'ios' })
  const mateStream = await open('mate-desk', helper.port)
  expect([ownerStream.answer, mateStream.answer]).toEqual(['opened', 'opened'])

  await mateStream.close()
  await closePane('mate-desk', r.home)
  expect(stopped).toEqual([])
  expect(await forward('owner-desk', helper.port)).toBe('opened')

  await call('mate-desk', 'emulator.attach', { worktree: r.home, backend: 'ios' })
  const mateAgain = await open('mate-desk', helper.port)
  await ownerStream.close()
  await closePane('owner-desk', r.home)
  expect(stopped).toEqual([])

  // The last one watching stops it, and its ports close with it.
  await mateAgain.close()
  await closePane('mate-desk', r.home)
  expect(stopped).toEqual([r.home])
  expect(await forward('mate-desk', helper.port)).toBe('refused')
})

it('stops counting a teammate whose window reloaded while their app stayed connected', async () => {
  const r = await rig()
  const { helper, stopped } = await simulatorOnTheHost(r)
  const { call, open, closePane } = desktops(r)

  await call('owner-desk', 'emulator.attach', { worktree: r.home, backend: 'ios' })
  await call('mate-desk', 'emulator.attach', { worktree: r.home, backend: 'ios' })
  // Their window reloads: its desktop ends the pane's forwards, and no pane close is sent.
  await (await open('mate-desk', helper.port)).close()

  await closePane('owner-desk', r.home)
  expect(stopped).toEqual([r.home])
})

it('releases a teammate’s watch and forwards when their socket closes', async () => {
  const r = await rig()
  const { helper, stopped } = await simulatorOnTheHost(r)
  const { call, forward, closePane, disconnect } = desktops(r)

  await call('owner-desk', 'emulator.attach', { worktree: r.home, backend: 'ios' })
  await call('mate-desk', 'emulator.attach', { worktree: r.home, backend: 'ios' })
  expect(await forward('mate-desk', helper.port)).toBe('opened')

  disconnect('mate-desk')
  expect(await forward('mate-desk', helper.port)).toBe('refused')
  await closePane('owner-desk', r.home)
  expect(stopped).toEqual([r.home])
})
