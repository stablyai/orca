import { describe, expect, it, vi } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../src/shared/execution-host/execution-host'
import { MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY } from '../../../src/shared/remote-runtime/relay/mobile-desktop-relay-contract'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { botGroupRoomClient, botGroupRoomKey } from './bot-group-room-host'

const PAIRED: RpcClient = {
  sendRequest: vi.fn(async () => ({ id: 'request', ok: true as const, result: {} })),
  subscribe: () => () => {},
  getState: () => 'connected',
  getReconnectAttempt: () => 0,
  getLastConnectedAt: () => null,
  updateTerminalSubscriptionViewport: () => {},
  onStateChange: () => () => {},
  notifyForeground: () => {},
  close: () => {}
}
const relayCapable = [MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY]
const SERVER: ExecutionHostId = 'runtime:studio-mac'

const client = (
  executionHost: ExecutionHostId | undefined,
  overrides: {
    paired?: RpcClient | null
    state?: 'connected' | 'disconnected'
    capabilities?: string[]
  } = {}
) =>
  botGroupRoomClient({
    paired: overrides.paired === undefined ? PAIRED : overrides.paired,
    state: overrides.state ?? 'connected',
    place: { pairedHostId: 'phone', groupId: 'g1', executionHost },
    desktopCapabilities: overrides.capabilities ?? relayCapable
  })

describe('botGroupRoomClient', () => {
  it('runs a server room’s calls on that server, not on the paired computer', async () => {
    const room = client(SERVER)
    expect(room).not.toBe(PAIRED)
    await room!.sendRequest('bots.groups.list', {})
    expect(PAIRED.sendRequest).toHaveBeenCalledWith(
      'bots.groups.list',
      {},
      expect.objectContaining({ envelope: expect.objectContaining({ executionHost: SERVER }) })
    )
  })

  it('keeps the paired computer’s own room on the paired client', () => {
    expect(client(undefined)).toBe(PAIRED)
    expect(client(LOCAL_EXECUTION_HOST_ID)).toBe(PAIRED)
  })

  it('refuses an unreachable server instead of falling back to the paired computer', () => {
    expect(client(SERVER, { capabilities: [] })).toBeNull()
  })

  it('opens nothing until the paired computer is connected', () => {
    expect(client(SERVER, { state: 'disconnected' })).toBeNull()
    expect(client(SERVER, { paired: null })).toBeNull()
  })
})

describe('botGroupRoomKey', () => {
  it('tells two computers’ rooms apart, so one room’s transcript never carries over', () => {
    const paired = botGroupRoomKey({
      pairedHostId: 'phone',
      groupId: 'g1',
      executionHost: undefined
    })
    const server = botGroupRoomKey({ pairedHostId: 'phone', groupId: 'g1', executionHost: SERVER })
    expect(server).not.toBe(paired)
  })
})
