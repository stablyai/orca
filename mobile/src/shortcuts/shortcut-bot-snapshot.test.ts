import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { BOTS_MOBILE_RUNTIME_CAPABILITY } from '../../../src/shared/bot-runtime-capabilities'

const saved = vi.hoisted((): { bots: string | null } => ({ bots: null }))
const mac = vi.hoisted((): { name: string; pairingId?: string } => ({ name: 'Test Mac' }))

vi.mock('../../modules/orca-shortcuts/src/index', () => ({
  OrcaShortcuts: {
    readBots: () => saved.bots,
    saveBots: (bots: string) => {
      saved.bots = bots
    }
  }
}))
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: async (key: string) =>
      key === 'orca:hosts'
        ? JSON.stringify([
            {
              id: 'mac',
              ...mac,
              endpoint: 'ws://10.0.0.2:6768',
              publicKeyB64: 'a2V5',
              lastConnected: 0
            }
          ])
        : null
  }
}))
vi.mock('expo-secure-store', () => ({ WHEN_UNLOCKED_THIS_DEVICE_ONLY: 0 }))
const app = vi.hoisted((): { changed: (state: string) => void } => ({ changed: () => {} }))
vi.mock('react-native', () => ({
  Platform: { OS: 'ios' },
  AppState: {
    addEventListener: (_type: string, listener: (state: string) => void) => {
      app.changed = listener
      return { remove: () => {} }
    }
  }
}))

import {
  createFakeRpcClient,
  rpcSuccess
} from '../mobile-web-shell/test-support/bridge-host-test-fakes'
import {
  evictUnwatchedHostBots,
  forgetHostBots,
  publishHostBots
} from '../bots/core/host-bot-store'
import type { PhoneBot } from '../bots/core/host-bots-operations'
import type { ConnectionState } from '../transport/connection/connection-state'
import { loadConnectedHostBots } from './load-connected-host-bots'
import { startShortcutBotSnapshot } from './shortcut-bot-snapshot'
import { shortcutBotSnapshotSchema } from './shortcut-bots'

const ADA = {
  id: 'ada',
  name: 'Ada',
  folder: 'ada',
  folderWorkspaceId: 'folder-ada',
  avatar: null,
  paused: false,
  agent: 'claude',
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

it('should save a computer’s bots when it connects again after a failed read', async () => {
  let state: ConnectionState = 'connecting'
  let connectedAt = 0
  let answersList = false
  const client = createFakeRpcClient({
    getState: () => state,
    getLastConnectedAt: () => connectedAt
  })
  client.sendRequest = async (method: string) => {
    if (method === 'status.get') {
      return rpcSuccess('status', { capabilities: [BOTS_MOBILE_RUNTIME_CAPABILITY] })
    }
    if (!answersList) {
      throw new Error('timed out')
    }
    return rpcSuccess('bots', { bots: [ADA], botsEnabled: true, hideBotCreatedWorkspaces: false })
  }
  const listeners = new Set<(next: ConnectionState) => void>()
  const announce = async () => {
    listeners.forEach((listener) => listener(state))
    await vi.advanceTimersByTimeAsync(2_000)
  }
  const reconnect = async () => {
    state = 'reconnecting'
    await announce()
    state = 'connected'
    connectedAt += 1
    await announce()
  }
  const stop = startShortcutBotSnapshot({
    getAllClients: () => [{ hostId: 'mac', client }],
    getKnownState: () => state,
    subscribeAllHosts: () => () => {},
    subscribeHostState: (_hostId, listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }
  })

  await reconnect()
  expect(saved.bots).toBeNull()

  answersList = true
  await reconnect()
  expect(saved.bots).toContain('"botId":"ada"')
  stop()
})

it('should drop a computer’s bots when it turns Bots off, and bring them back when it is on', async () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the list saves only fields ADA has.
  const bots = [ADA] as unknown as PhoneBot[]
  const publish = async (key: string, enabled: boolean) => {
    publishHostBots(key, { bots: enabled ? bots : [], enabled, hideBotCreated: false })
    await vi.advanceTimersByTimeAsync(2_000)
  }
  const savedOn = () =>
    shortcutBotSnapshotSchema
      .parse(JSON.parse(saved.bots ?? '{}'))
      .bots.map((bot) => bot.executionHostId)
  const stop = startShortcutBotSnapshot({
    getAllClients: () => [],
    getKnownState: () => 'disconnected',
    subscribeAllHosts: () => () => {},
    subscribeHostState: () => () => {}
  })
  await publish('mac\nlocal', true)
  expect(savedOn()).toEqual(['local'])
  await publish('mac\nlocal', false)
  expect(savedOn()).toEqual([])
  await publish('mac\nlocal', true)
  expect(savedOn()).toEqual(['local'])
  stop()
})

it('should keep bots not read since launch up to date when their computer is renamed or paired again', async () => {
  const bot = {
    id: 'mac server ada',
    pairedHostId: 'mac',
    executionHostId: 'runtime:unread',
    botId: 'ada',
    name: 'Ada',
    computerName: 'Test Mac',
    folderWorkspaceId: 'folder-ada',
    initial: 'A'
  }
  saved.bots = JSON.stringify({ savedAt: 0, bots: [bot] })
  mac.name = 'Renamed Mac'
  const stop = startShortcutBotSnapshot({
    getAllClients: () => [],
    getKnownState: () => 'disconnected',
    subscribeAllHosts: () => () => {},
    subscribeHostState: () => () => {}
  })
  await vi.advanceTimersByTimeAsync(2_000)
  expect(shortcutBotSnapshotSchema.parse(JSON.parse(saved.bots)).bots).toContainEqual({
    ...bot,
    computerName: 'Renamed Mac'
  })
  mac.name = 'Renamed again'
  mac.pairingId = 'again'
  app.changed('inactive')
  await vi.advanceTimersByTimeAsync(0)
  expect(shortcutBotSnapshotSchema.parse(JSON.parse(saved.bots)).bots).toContainEqual({
    ...bot,
    computerName: 'Renamed again',
    pairingId: 'again'
  })
  stop()
})

it.each([
  ['it is paired again', () => forgetHostBots('mac'), false],
  ['its @ picker closes', () => void evictUnwatchedHostBots('mac\nlocal'), false],
  ['another screen read it first', () => forgetHostBots('mac'), true]
])(
  'should read a computer’s bots once more when its listing is dropped as %s',
  async (_case, drop, listedFirst) => {
    forgetHostBots('mac')
    if (listedFirst) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the list saves only fields ADA has.
      publishHostBots('mac\nlocal', { bots: [ADA] as unknown as PhoneBot[], hideBotCreated: false })
    }
    let reads = 0
    const client = createFakeRpcClient({ getState: () => 'connected', getLastConnectedAt: () => 1 })
    client.sendRequest = async (method: string) => {
      if (method === 'status.get') {
        return rpcSuccess('status', { capabilities: [BOTS_MOBILE_RUNTIME_CAPABILITY] })
      }
      reads += 1
      return rpcSuccess('bots', { bots: [ADA], botsEnabled: true, hideBotCreatedWorkspaces: false })
    }
    const stop = loadConnectedHostBots({
      getAllClients: () => [{ hostId: 'mac', client }],
      getKnownState: () => 'connected',
      subscribeAllHosts: () => () => {},
      subscribeHostState: () => () => {}
    })
    await vi.advanceTimersByTimeAsync(2_000)
    const first = listedFirst ? 0 : 1
    expect(reads).toBe(first)

    drop()
    await vi.advanceTimersByTimeAsync(2_000)
    expect(reads).toBe(first + 1)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(reads).toBe(first + 1)
    stop()
  }
)
