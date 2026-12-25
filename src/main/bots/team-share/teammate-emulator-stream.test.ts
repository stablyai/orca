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
