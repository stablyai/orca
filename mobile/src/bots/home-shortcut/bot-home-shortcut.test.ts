import { beforeEach, expect, it, vi } from 'vitest'
import type { HomeShortcut } from '../../../modules/orca-home-shortcuts/src/index'
import { BOTS_MOBILE_RUNTIME_CAPABILITY } from '../../../../src/shared/bot-runtime-capabilities'
import { makeTestBot } from '../../../../src/shared/bots/bot.test-fixture'
import {
  createFakeRpcClient,
  rpcSuccess
} from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { pinBotShortcut, refreshBotShortcuts } from './bot-home-shortcut'

const launcher = vi.hoisted(() => ({ icons: new Map<string, HomeShortcut>() }))

vi.mock('react-native', () => ({ Image: { resolveAssetSource: () => ({ uri: 'face' }) } }))
vi.mock('../mobile-bot-mascot-assets', () => ({}))
vi.mock('../mobile-bot-outfit-assets', () => ({}))
vi.mock('../../host-catalog/host-store', () => ({ loadHostCatalog: async () => [{ id: 'desk' }] }))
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

const host = { pairedHostId: 'desk', executionHost: 'local' } as const

/** A desktop whose uploaded pictures arrive only when the test sends them. */
function desktop() {
  const bots = new Map<string, { name: string; avatar: string }>()
  const pictures: { send: () => void }[] = []
  const client = createFakeRpcClient()
  client.sendRequest = async (method) => {
    if (method === 'status.get') {
      return rpcSuccess('status', { capabilities: [BOTS_MOBILE_RUNTIME_CAPABILITY] })
    }
    if (method === 'bots.list') {
      return rpcSuccess('list', {
        bots: [...bots].map(([id, look]) => ({ ...makeTestBot(), id, ...look })),
        botsEnabled: true,
        hideBotCreatedWorkspaces: false
      })
    }
    return new Promise((resolve) =>
      pictures.push({ send: () => resolve(rpcSuccess('picture', { png: 'cGljdHVyZQ==' })) })
    )
  }
  const pictureAsked = (count: number) =>
    vi.waitFor(() => expect(pictures.length).toBeGreaterThanOrEqual(count))
  return { bots, client, pictures, pictureAsked }
}

const names = () => Object.fromEntries([...launcher.icons].map(([id, { label }]) => [id, label]))

function pinned(id: string) {
  const icon = { background: '#000000', layers: [] }
  launcher.icons.set(id, { ...host, id, look: 'old', label: 'Old', url: `orca://bot/${id}`, icon })
}

beforeEach(() => launcher.icons.clear())

it('keeps what a later refresh drew when an earlier one finishes after it', async () => {
  const { bots, client, pictures, pictureAsked } = desktop()
  pinned('a')
  bots.set('a', { name: 'First', avatar: 'upload:1' })
  const earlier = refreshBotShortcuts(client, 'desk')
  await pictureAsked(1)
  bots.set('a', { name: 'Second', avatar: 'upload:2' })
  const later = refreshBotShortcuts(client, 'desk')
  await pictureAsked(2)

  pictures[1]?.send()
  await later
  pictures[0]?.send()
  await earlier

  expect(names()).toEqual({ a: 'Second' })
})

it('keeps a pin made during a refresh, and still redraws the other bots', async () => {
  const { bots, client, pictures, pictureAsked } = desktop()
  pinned('a')
  pinned('b')
  bots.set('a', { name: 'First', avatar: 'upload:1' })
  bots.set('b', { name: 'Other', avatar: '🚀' })
  const refresh = refreshBotShortcuts(client, 'desk')
  await pictureAsked(1)
  bots.set('a', { name: 'Second', avatar: 'upload:2' })
  const pin = pinBotShortcut(client, host, 'a')
  await pictureAsked(2)

  pictures[1]?.send()
  await pin
  pictures[0]?.send()
  await refresh

  expect(names()).toEqual({ a: 'Second', b: 'Other' })
})
