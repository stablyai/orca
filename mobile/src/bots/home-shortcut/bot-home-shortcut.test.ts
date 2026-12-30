import { beforeEach, expect, it, vi } from 'vitest'
import type { HomeShortcut } from '../../../modules/orca-home-shortcuts/src/index'
import { BOTS_MOBILE_RUNTIME_CAPABILITY } from '../../../../src/shared/bot-runtime-capabilities'
import { MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY } from '../../../../src/shared/remote-runtime/relay/mobile-desktop-relay-contract'
import { makeTestBot } from '../../../../src/shared/bots/core/bot.test-fixture'
import {
  createFakeRpcClient,
  rpcSuccess
} from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { RpcClientConnectionState } from '../../transport/rpc/rpc-client-connection-state'
import { RpcClientRequestTracker } from '../../transport/rpc/rpc-client-request-tracker'
import { pinBotShortcut, refreshBotShortcuts } from './bot-home-shortcut'

const launcher = vi.hoisted(() => ({ icons: new Map<string, HomeShortcut>() }))

vi.mock('react-native', () => ({ Image: { resolveAssetSource: () => ({ uri: 'face' }) } }))
vi.mock('../avatars/mobile-bot-mascot-assets', () => ({}))
vi.mock('../avatars/mobile-bot-outfit-assets', () => ({}))
vi.mock('../../host-catalog/host-store', () => ({
  loadHostCatalog: async () => [{ id: 'desk' }, { id: 'laptop' }]
}))
vi.mock('../../../modules/orca-home-shortcuts/src/index', () => {
  const draw = async (shortcut: HomeShortcut) => {
    launcher.icons.set(shortcut.id, shortcut)
    return true
  }
  return {
    OrcaHomeShortcuts: {
      isPinSupported: () => true,
      pinned: async () => [...launcher.icons.values()],
      requestPin: draw,
      update: draw
    }
  }
})

const on = (pairedHostId: string) => ({ pairedHostId, executionHost: 'local' }) as const

/** A computer that holds back, or fails to read, the uploaded pictures the test names. */
function computer() {
  const bots = new Map<string, { name: string; avatar: string }>()
  const held = new Map<string, Promise<void>>()
  const unreadable = new Set<string>()
  const asked: string[] = []
  const relayed: string[] = []
  const client = createFakeRpcClient()
  client.sendRequest = async (method, _params, options) => {
    if (options?.envelope?.executionHost) {
      relayed.push(`${method} ${options.envelope.idlePassive ? 'passive' : 'asked'}`)
    }
    if (method === 'status.get') {
      return rpcSuccess('status', {
        capabilities: [BOTS_MOBILE_RUNTIME_CAPABILITY, MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY]
      })
    }
    if (method === 'bots.list') {
      return rpcSuccess('list', {
        bots: [...bots].map(([id, look]) => ({ ...makeTestBot(), id, ...look })),
        botsEnabled: true,
        hideBotCreatedWorkspaces: false
      })
    }
    const picture = bots.get('a')?.avatar ?? ''
    asked.push(picture)
    await held.get(picture)
    if (unreadable.has(picture)) {
      throw new Error('unreadable')
    }
    return rpcSuccess('picture', { png: 'cGljdHVyZQ==' })
  }
  const hold = (picture: string) => {
    const { promise, resolve } = Promise.withResolvers<void>()
    held.set(picture, promise)
    return resolve
  }
  const isAsked = (picture: string) => vi.waitFor(() => expect(asked).toContain(picture))
  return { bots, client, unreadable, relayed, hold, isAsked }
}

const icons = () =>
  Object.fromEntries(
    [...launcher.icons].map(([id, { label, pairedHostId }]) => [id, `${label} on ${pairedHostId}`])
  )

function pinned(id: string, pairedHostId = 'desk') {
  const icon = { background: '#000000', layers: [] }
  const url = `orca://bot/${id}`
  launcher.icons.set(id, { ...on(pairedHostId), id, look: 'old', label: 'Old', url, icon })
}

/** Everything but a held picture is promises alone, which all finish before an immediate runs. */
const settle = () => new Promise((resolve) => setImmediate(resolve))

beforeEach(() => launcher.icons.clear())

it('draws the newer look when a refresh overlaps an older one', async () => {
  const desk = computer()
  pinned('a')
  desk.bots.set('a', { name: 'First', avatar: 'upload:1' })
  const release = desk.hold('upload:1')
  const older = refreshBotShortcuts(desk.client, 'desk')
  await desk.isAsked('upload:1')
  desk.bots.set('a', { name: 'Second', avatar: 'upload:2' })
  const newer = refreshBotShortcuts(desk.client, 'desk')
  await settle()
  release()
  await Promise.all([older, newer])

  expect(icons()).toEqual({ a: 'Second on desk' })
})

it('pins without waiting for a refresh, which keeps the pin and redraws the other bots', async () => {
  const desk = computer()
  pinned('a')
  pinned('b')
  desk.bots.set('a', { name: 'First', avatar: 'upload:1' })
  desk.bots.set('b', { name: 'Other', avatar: '🚀' })
  const release = desk.hold('upload:1')
  const refresh = refreshBotShortcuts(desk.client, 'desk')
  await desk.isAsked('upload:1')
  desk.bots.set('a', { name: 'Second', avatar: 'upload:2' })
  await pinBotShortcut(desk.client, on('desk'), 'a')
  release()
  await refresh

  expect(icons()).toEqual({ a: 'Second on desk', b: 'Other on desk' })
})

it('draws the newer look when a refresh overlaps an older pin', async () => {
  const desk = computer()
  pinned('a')
  desk.bots.set('a', { name: 'First', avatar: 'upload:1' })
  const release = desk.hold('upload:1')
  const pin = pinBotShortcut(desk.client, on('desk'), 'a')
  await desk.isAsked('upload:1')
  desk.bots.set('a', { name: 'Second', avatar: 'upload:2' })
  const refresh = refreshBotShortcuts(desk.client, 'desk')
  await settle()
  release()
  await Promise.all([pin, refresh])
  await settle()

  expect(icons()).toEqual({ a: 'Second on desk' })
})

it('refreshes one computer while another never answers', async () => {
  const [desk, laptop] = [computer(), computer()]
  pinned('a')
  pinned('b', 'laptop')
  desk.bots.set('a', { name: 'Desk', avatar: 'upload:1' })
  laptop.bots.set('b', { name: 'Laptop', avatar: '🚀' })
  const release = desk.hold('upload:1')
  const stuck = refreshBotShortcuts(desk.client, 'desk')
  await desk.isAsked('upload:1')
  await refreshBotShortcuts(laptop.client, 'laptop')

  expect(icons()).toEqual({ a: 'Old on desk', b: 'Laptop on laptop' })
  release()
  await stuck
})

it('keeps the look it could read when a newer picture fails', async () => {
  const desk = computer()
  pinned('a')
  desk.bots.set('a', { name: 'First', avatar: 'upload:1' })
  const release = desk.hold('upload:1')
  const older = refreshBotShortcuts(desk.client, 'desk')
  await desk.isAsked('upload:1')
  desk.bots.set('a', { name: 'Second', avatar: 'upload:2' })
  desk.unreadable.add('upload:2')
  const newer = refreshBotShortcuts(desk.client, 'desk')
  await settle()
  release()
  await Promise.all([older, newer])

  expect(icons()).toEqual({ a: 'First on desk' })
})

it('moves a removed computer’s icon to the one that lists the bot', async () => {
  const [desk, laptop] = [computer(), computer()]
  pinned('a', 'removed')
  desk.bots.set('a', { name: 'First', avatar: 'upload:1' })
  const release = desk.hold('upload:1')
  const listed = refreshBotShortcuts(desk.client, 'desk')
  await desk.isAsked('upload:1')
  await refreshBotShortcuts(laptop.client, 'laptop')
  release()
  await listed

  expect(icons()).toEqual({ a: 'First on desk' })
})

it('keeps a pin from another computer that lists the same bot', async () => {
  const [desk, laptop] = [computer(), computer()]
  pinned('a')
  desk.bots.set('a', { name: 'Desk', avatar: 'upload:1' })
  laptop.bots.set('a', { name: 'Laptop', avatar: '🚀' })
  const release = desk.hold('upload:1')
  const stuck = refreshBotShortcuts(desk.client, 'desk')
  await desk.isAsked('upload:1')
  await pinBotShortcut(laptop.client, on('laptop'), 'a')
  expect(icons()).toEqual({ a: 'Laptop on laptop' })
  release()
  await stuck

  expect(icons()).toEqual({ a: 'Laptop on laptop' })
})

it('marks a refresh’s relayed reads as nobody asking, but not a pin’s', async () => {
  const desk = computer()
  const server = { pairedHostId: 'desk', executionHost: 'runtime:server' } as const
  desk.bots.set('a', { name: 'First', avatar: 'upload:1' })
  await pinBotShortcut(desk.client, server, 'a')
  await settle()
  const [status, list, picture, ...refresh] = desk.relayed
  expect([status, list, picture]).toEqual([
    'status.get asked',
    'bots.list asked',
    'bots.avatar.read asked'
  ])
  expect(refresh).toEqual(['status.get passive', 'bots.list passive'])

  desk.relayed.length = 0
  desk.bots.set('a', { name: 'Second', avatar: 'upload:2' })
  await refreshBotShortcuts(desk.client, 'desk')
  expect(desk.relayed).toEqual([
    'status.get passive',
    'bots.list passive',
    'bots.avatar.read passive'
  ])
  expect(icons()).toEqual({ a: 'Second on desk' })
})

/** The computer behind the app's own connection code, whose connection drops once it answers `method`. */
function dropsAfter(method: string, { client: computerClient }: ReturnType<typeof computer>) {
  const link = new RpcClientConnectionState({
    endpoint: 'ws://desk',
    getReconnectAttempt: () => 0,
    isClosed: () => false
  })
  link.publish('connected')
  let nextId = 0
  let drops = true
  const requests = new RpcClientRequestTracker({
    nextId: () => String((nextId += 1)),
    getState: () => link.get(),
    waitForConnected: (timeoutMs) => link.waitForConnected(timeoutMs),
    sendFrame: ({ id, method: asked, params, envelope }) => {
      void computerClient.sendRequest(asked, params, { envelope }).then((reply) => {
        requests.resolve({ ...reply, id })
        if (drops && asked === method) {
          drops = false
          link.publish('reconnecting')
        }
      })
      return true
    }
  })
  const client = createFakeRpcClient({ getState: () => link.get() })
  client.sendRequest = (...request) => requests.sendRequest(...request)
  return { client, reconnect: () => link.publish('connected') }
}

it.each([
  ['local', 'status.get'],
  ['local', 'bots.list'],
  ['runtime:server', 'status.get'],
  ['runtime:server', 'bots.list']
] as const)(
  'fails a pin on %s when the connection drops after %s, and never pins it later',
  async (executionHost, method) => {
    const desk = computer()
    desk.bots.set('a', { name: 'First', avatar: 'upload:1' })
    const { client, reconnect } = dropsAfter(method, desk)
    const host = { pairedHostId: 'desk', executionHost }
    let outcome = 'waiting'
    const pin = pinBotShortcut(client, host, 'a').then(
      () => (outcome = 'pinned'),
      () => (outcome = 'failed')
    )
    await settle()
    expect(outcome).toBe('failed')
    reconnect()
    await pin
    await settle()
    expect(icons()).toEqual({})

    await pinBotShortcut(client, host, 'a')
    expect(icons()).toEqual({ a: 'First on desk' })
  }
)
