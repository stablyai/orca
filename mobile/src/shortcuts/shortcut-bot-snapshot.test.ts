import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { BOTS_MOBILE_RUNTIME_CAPABILITY } from '../../../src/shared/bot-runtime-capabilities'

const saved = vi.hoisted((): { bots: string | null } => ({ bots: null }))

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
              name: 'Test Mac',
              endpoint: 'ws://10.0.0.2:6768',
              publicKeyB64: 'a2V5',
              lastConnected: 0
            }
          ])
        : null
  }
}))
vi.mock('expo-secure-store', () => ({ WHEN_UNLOCKED_THIS_DEVICE_ONLY: 0 }))
vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }))

import { hostBotsKey, readHostBots } from '../bots/host-bots-read'
import {
  createFakeRpcClient,
  rpcSuccess
} from '../mobile-web-shell/test-support/bridge-host-test-fakes'
import { hostReadClient } from '../query/host-read-client'
import type { ConnectionState } from '../transport/connection/connection-state'
import { startShortcutBotSnapshot } from './shortcut-bot-snapshot'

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

it('should save a computer’s bots once per launch when it connects, trying again after a failed read', async () => {
  let state: ConnectionState = 'connecting'
  let connectedAt = 0
  let listReads = 0
  const client = createFakeRpcClient({
    getState: () => state,
    getLastConnectedAt: () => connectedAt
  })
  client.sendRequest = async (method: string) => {
    if (method === 'status.get') {
      return rpcSuccess('status', { capabilities: [BOTS_MOBILE_RUNTIME_CAPABILITY] })
    }
    listReads += 1
    if (listReads === 1) {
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

  const readAsFeed = () => {
    if (state === 'connected') {
      void readHostBots(hostReadClient(client), hostBotsKey('mac'))
    }
  }
  listeners.add(readAsFeed)
  await reconnect()
  listeners.delete(readAsFeed)
  await announce()
  expect({ listReads, saved: saved.bots }).toEqual({ listReads: 1, saved: null })

  await reconnect()
  expect(listReads).toBe(2)
  expect(saved.bots).toContain('"botId":"ada"')

  await reconnect()
  expect(listReads).toBe(2)
  stop()
})
