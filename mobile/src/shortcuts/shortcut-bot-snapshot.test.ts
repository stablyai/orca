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

import {
  createFakeRpcClient,
  rpcSuccess
} from '../mobile-web-shell/test-support/bridge-host-test-fakes'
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
