import { connect, type Socket } from 'node:net'
import { Duplex, PassThrough } from 'node:stream'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { RemoteCommandChannel } from '../../managed-server/install/remote-install-transport'
import type { OrcadHostTransport } from '../../managed-server/install/orcad-host-transport'
import type { StartedPortForward } from '../../ssh/port-forwarding/ssh-port-forward-provider'
import type * as DistroCatalog from '../discovery/distro-catalog'
import {
  noteWslDistroWoken,
  wasWslDistroMayHaveStoppedSince
} from '../discovery/wsl-background-distro-gate'
import { resolveRunningWslDistros } from '../discovery/wsl-running-distro-cache'
import { WslOrcadBridgeActivity, wslHostBridgeEvents } from './wsl-orcad-bridge-activity'
import { listenWslOrcadStdioBridge } from './wsl-orcad-stdio-bridge'

const wsl = vi.hoisted(() => ({ list: async (): Promise<string[]> => [], lists: 0 }))
vi.mock('../discovery/distro-catalog', async (importOriginal) => ({
  ...(await importOriginal<typeof DistroCatalog>()),
  listRunningWslDistrosAsync: (
    options: Parameters<typeof DistroCatalog.listRunningWslDistrosAsync>[0]
  ) =>
    resolveRunningWslDistros(() => {
      wsl.lists += 1
      return wsl.list()
    }, options)
}))

const CLOSE_FRAME = Buffer.from([0x88, 0x82, 0, 0, 0, 0, 0x03, 0xe8])
const CLOSE_REPLY = Buffer.from([0x88, 2, 0x03, 0xe8])
const platform = process.platform
let forward: StartedPortForward
let guests: { channel: RemoteCommandChannel; received: Buffer[] }[] = []
let sockets: Socket[] = []

function openGuest(): RemoteCommandChannel {
  const received: Buffer[] = []
  const duplex = new Duplex({
    emitClose: false,
    read() {},
    write(chunk: Buffer, _encoding, done) {
      received.push(chunk)
      done()
    }
  })
  const extras = { stderr: new PassThrough(), close: () => {} }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the bridge uses only the stream, `stderr`, `close` and the exit/close events.
  const channel = Object.assign(duplex, extras) as unknown as RemoteCommandChannel
  guests.push({ channel, received })
  return channel
}

function guestEnds(index: number): void {
  const { channel } = guests[index]!
  channel.once('end', () => {
    channel.emit('exit', 0)
    channel.emit('close', 0)
  })
  channel.push(null)
}

function dial(): Socket {
  const socket = connect(forward.entry.localPort, '127.0.0.1')
  socket.on('error', () => {})
  socket.resume()
  sockets.push(socket)
  return socket
}

async function dialOpened(): Promise<Socket> {
  const before = guests.length
  const socket = dial()
  await vi.waitFor(() => expect(guests).toHaveLength(before + 1))
  return socket
}

beforeEach(async () => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  guests = []
  sockets = []
  wsl.list = async () => ['Ubuntu']
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every dependency that would use the transport is faked below.
  const transport = {} as OrcadHostTransport
  forward = await listenWslOrcadStdioBridge(
    transport,
    {
      environmentId: 'env',
      distro: 'Ubuntu',
      remotePort: 1,
      localPort: 0,
      label: 'test',
      events: wslHostBridgeEvents(new WslOrcadBridgeActivity(), {
        environmentId: 'env',
        distro: 'Ubuntu'
      })
    },
    {
      resolveBridge: async () => ({ command: '', mode: 'raw', wrapCommand: true }),
      checkBridge: async () => undefined,
      controlSocketExists: async () => false,
      openChannel: async () => openGuest()
    }
  )
})

afterEach(async () => {
  await forward.close()
  for (const socket of sockets) {
    socket.destroy()
  }
  Object.defineProperty(process, 'platform', { value: platform })
})

it('refuses a redial into a distro that stopped, while a sibling bridge still looks open', async () => {
  const dropped = await dialOpened()
  await dialOpened()
  wsl.list = async () => []

  guestEnds(0)
  await new Promise((resolve) => dropped.once('close', resolve))
  await new Promise((resolve) => dial().once('close', resolve))

  expect(guests).toHaveLength(2)
})

it('does not accept a running answer whose read began before the drop', async () => {
  await dialOpened()
  await dialOpened()
  await dialOpened()
  guestEnds(0)
  const early = Promise.withResolvers<string[]>()
  wsl.list = () => early.promise
  wsl.lists = 0
  const redial = dial()
  await vi.waitFor(() => expect(wsl.lists).toBe(1))

  guestEnds(1)
  await new Promise((resolve) => guests[1]!.channel.once('close', resolve))
  wsl.list = async () => []
  early.resolve(['Ubuntu'])
  await new Promise((resolve) => redial.once('close', resolve))

  expect(guests).toHaveLength(3)
})

it('lists nothing after a socket the desktop closed itself', async () => {
  const closing = await dialOpened()
  await dialOpened()
  closing.write(CLOSE_FRAME)
  await vi.waitFor(() => expect(guests[0]!.received).toHaveLength(1))
  guestEnds(0)
  await new Promise((resolve) => closing.once('close', resolve))
  wsl.lists = 0

  await dialOpened()

  expect(wsl.lists).toBe(0)
})

it.each([
  ['answered close', CLOSE_REPLY, 0, false],
  ['close without an answer', null, 0, true],
  ['server stopping as the desktop closes', Buffer.from([0x88, 2, 0x03, 0xf4]), 0, true],
  ['bridge killed after the answer', CLOSE_REPLY, 1, true]
])('ends its last bridge as a possible stop or not: %s', async (_name, reply, code, stops) => {
  // An earlier case's stop must not hold this dial.
  noteWslDistroWoken('Ubuntu', performance.now())
  const closing = await dialOpened()
  closing.write(CLOSE_FRAME)
  await vi.waitFor(() => expect(guests[0]!.received).toHaveLength(1))
  const { channel } = guests[0]!
  const closedAt = performance.now()
  if (reply) {
    channel.push(reply)
  }
  channel.once('end', () => {
    channel.emit('exit', code)
    channel.emit('close', code)
  })
  channel.push(null)
  await new Promise((resolve) => closing.once('close', resolve))

  expect(wasWslDistroMayHaveStoppedSince('Ubuntu', closedAt)).toBe(stops)
})
