import { describe, expect, it, vi } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId,
  toSshExecutionHostId
} from '../../../src/shared/execution-host/execution-host'
import { botGroupRoomPaneKey } from '../../../src/shared/bots/bot-notification-pane-keys'
import { MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY } from '../../../src/shared/remote-runtime/relay/mobile-desktop-relay-contract'
import { BridgePageReaders } from '../mobile-web-shell/host-bridge/bridge-page-readers'
import { isSameScreen } from '../navigation/host-stack-route-match'
import {
  navigateToHostStackRoute,
  type HostStackNavigationState
} from '../navigation/host-stack-navigation'
import { getNotificationNavigationTarget } from '../notifications/navigation/notification-routing'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import {
  botGroupRoomClient,
  botGroupRoomKey,
  botGroupRouteHref,
  botGroupRouteTarget,
  botGroupScreenKey,
  parseGroupRouteExecutionHost
} from './bot-group-room-host'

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
  it('routes a server room’s calls to that server and refuses an unreachable server without falling back', async () => {
    const room = client(SERVER)
    expect(room).not.toBe(PAIRED)
    await room!.sendRequest('bots.groups.list', {})
    expect(PAIRED.sendRequest).toHaveBeenCalledWith(
      'bots.groups.list',
      {},
      expect.objectContaining({ envelope: expect.objectContaining({ executionHost: SERVER }) })
    )
    expect(client(undefined)).toBe(PAIRED)
    expect(client(LOCAL_EXECUTION_HOST_ID)).toBe(PAIRED)
    expect(client(SERVER, { capabilities: [] })).toBeNull()
    expect(client(SERVER, { state: 'disconnected' })).toBeNull()
    expect(client(SERVER, { paired: null })).toBeNull()
  })
})

describe('botGroupRoomKey and botGroupRouteHref', () => {
  it('distinguishes paired and relayed rooms and carries executionHost only for relayed servers', () => {
    expect(
      botGroupRoomKey({ pairedHostId: 'phone', groupId: 'g1', executionHost: SERVER })
    ).not.toBe(botGroupRoomKey({ pairedHostId: 'phone', groupId: 'g1', executionHost: undefined }))
    expect(botGroupRouteHref('phone', 'g1')).toBe('/h/phone/group/g1')
    expect(botGroupRouteHref('phone', 'g1', LOCAL_EXECUTION_HOST_ID)).toBe('/h/phone/group/g1')
    expect(botGroupRouteHref('phone', 'g1', SERVER)).toBe(
      '/h/phone/group/g1?executionHost=runtime%3Astudio-mac'
    )
    expect(botGroupRouteHref('phone', 'g1', SERVER, 't1')).toBe(
      '/h/phone/group/g1?threadId=t1&executionHost=runtime%3Astudio-mac'
    )
  })

  it('rejects explicit invalid executionHost values instead of falling back to the desktop, and opens an SSH workspace’s room on the desktop', () => {
    expect(parseGroupRouteExecutionHost(undefined)).toEqual({
      kind: 'local',
      executionHost: undefined
    })
    expect(parseGroupRouteExecutionHost(LOCAL_EXECUTION_HOST_ID)).toEqual({
      kind: 'local',
      executionHost: undefined
    })
    expect(parseGroupRouteExecutionHost(SERVER)).toEqual({
      kind: 'runtime',
      executionHost: SERVER
    })
    // The paired desktop drives an SSH workspace, so its room is the desktop's own.
    expect(parseGroupRouteExecutionHost('ssh:lab')).toEqual({
      kind: 'local',
      executionHost: undefined
    })
    expect(parseGroupRouteExecutionHost('invalid')).toEqual({ kind: 'invalid' })
    // What an SSH workspace's router pushes reaches the desktop's room and its paired client.
    const pushed = new URLSearchParams(
      botGroupRouteHref('phone', 'g1', toSshExecutionHostId('lab'), 't1').split('?')[1]
    )
    const target = parseGroupRouteExecutionHost(pushed.get('executionHost') ?? undefined)
    expect(target).toEqual({ kind: 'local', executionHost: undefined })
    expect(client(target.kind === 'local' ? target.executionHost : SERVER)).toBe(PAIRED)
  })

  it('refuses relayed group routes on older desktop bundles and preserves executionHost in notifications', () => {
    const refused: string[] = []
    const readers = new BridgePageReaders(undefined, false, (issue) => refused.push(issue))
    const relayedRoute = { pathname: '/h/phone/group/g1', params: { executionHost: SERVER } }
    const trailingSlashRoute = { pathname: '/h/phone/group/g1/', params: { executionHost: SERVER } }
    const localParamRoute = {
      pathname: '/h/phone/group/g1',
      params: { executionHost: LOCAL_EXECUTION_HOST_ID }
    }
    readers.ready({ v: 1, type: 'ready' })
    expect(readers.accepts(localParamRoute)).toBe(true)
    expect(readers.accepts(relayedRoute)).toBe(false)
    expect(readers.accepts(trailingSlashRoute)).toBe(false)
    expect(refused).toEqual(['relayed-group-rooms-unsupported', 'relayed-group-rooms-unsupported'])

    readers.ready({ v: 1, type: 'ready', relayedGroupRooms: true })
    expect(readers.accepts(relayedRoute)).toBe(true)
    expect(readers.accepts(trailingSlashRoute)).toBe(true)

    const target = getNotificationNavigationTarget({
      hostId: 'desktop',
      executionHost: SERVER,
      paneKey: botGroupRoomPaneKey('g1')
    })
    expect(target?.sessionTarget).toEqual({
      name: '[hostId]/group/[groupId]',
      params: { hostId: 'desktop', groupId: 'g1', executionHost: SERVER }
    })
    // An SSH workspace's room is the paired desktop's, as its route reads it.
    expect(
      getNotificationNavigationTarget({
        hostId: 'desktop',
        executionHost: 'ssh:lab',
        paneKey: botGroupRoomPaneKey('g1')
      })?.sessionTarget
    ).toEqual({ name: '[hostId]/group/[groupId]', params: { hostId: 'desktop', groupId: 'g1' } })
    expect(
      getNotificationNavigationTarget({
        hostId: 'desktop',
        executionHost: 'invalid',
        paneKey: botGroupRoomPaneKey('g1')
      })?.sessionTarget
    ).toBeNull()
    expect(
      getNotificationNavigationTarget({
        hostId: 'desktop',
        executionHost: 42,
        paneKey: botGroupRoomPaneKey('g1')
      })?.sessionTarget
    ).toBeNull()
    expect(
      isSameScreen(
        { name: '[hostId]/group/[groupId]', params: { hostId: 'desktop', groupId: 'g1' } },
        target!.sessionTarget!
      )
    ).toBe(false)
    expect(
      isSameScreen(
        {
          name: '[hostId]/group/[groupId]',
          params: { hostId: 'desktop', groupId: 'g1', executionHost: 42 }
        },
        { name: '[hostId]/group/[groupId]', params: { hostId: 'desktop', groupId: 'g1' } }
      )
    ).toBe(false)
  })

  it('takes an SSH workspace’s room for the desktop’s, and keeps sessions apart', () => {
    const room = { hostId: 'desktop', groupId: 'g1' }
    expect(
      isSameScreen(
        { name: '[hostId]/group/[groupId]', params: { ...room, executionHost: 'ssh:lab' } },
        { name: '[hostId]/group/[groupId]', params: room }
      )
    ).toBe(true)
    expect(
      isSameScreen(
        { name: '[hostId]/group/[groupId]', params: room },
        { name: '[hostId]/group/[groupId]', params: { ...room, executionHost: 'ssh:lab' } }
      )
    ).toBe(true)
    expect(
      isSameScreen(
        { name: '[hostId]/group/[groupId]', params: { ...room, executionHost: 'ssh:lab' } },
        { name: '[hostId]/group/[groupId]', params: { ...room, executionHost: SERVER } }
      )
    ).toBe(false)
    const session = { hostId: 'desktop', worktreeId: 'w1' }
    expect(
      isSameScreen(
        { name: '[hostId]/session/[worktreeId]', params: { ...session, executionHost: 'ssh:lab' } },
        { name: '[hostId]/session/[worktreeId]', params: session }
      )
    ).toBe(false)
  })

  it('leaves a thread for its main room in place, and reopens the same thread in place', () => {
    const dispatch = vi.fn()
    const push = vi.fn()
    const state: HostStackNavigationState = {
      routes: [
        {
          name: 'h',
          state: {
            key: 'host-stack',
            routes: [
              {
                key: 'room',
                name: '[hostId]/group/[groupId]',
                params: { hostId: 'desktop', groupId: 'g1', threadId: 't1' }
              }
            ]
          }
        }
      ]
    }
    const open = (threadId?: string) =>
      navigateToHostStackRoute(
        { addListener: () => () => {}, dispatch, getState: () => state },
        { push, replace: push },
        'desktop',
        botGroupRouteTarget('desktop', 'g1', undefined, threadId),
        true
      )
    open()
    expect(dispatch).toHaveBeenLastCalledWith({
      type: 'SET_PARAMS',
      target: 'host-stack',
      source: 'room',
      payload: {
        params: { threadId: '', hostId: 'desktop', groupId: 'g1', roomOpen: expect.any(String) }
      }
    })
    open('t1')
    expect(dispatch).toHaveBeenLastCalledWith({
      type: 'SET_PARAMS',
      target: 'host-stack',
      source: 'room',
      payload: {
        params: { hostId: 'desktop', groupId: 'g1', threadId: 't1', roomOpen: expect.any(String) }
      }
    })
    expect(push).not.toHaveBeenCalled()
  })

  it('reloads the room on show for each open, though its page moved threads on its own', () => {
    const params: Record<string, string> = { hostId: 'desktop', groupId: 'g1' }
    const route = { key: 'room', name: '[hostId]/group/[groupId]', params }
    const state: HostStackNavigationState = {
      routes: [{ name: 'h', state: { key: 'host-stack', routes: [route] } }]
    }
    // The native screen's key, after the open's params merge into the route.
    const openedKey = (asked?: string) => {
      const dispatch = vi.fn()
      navigateToHostStackRoute(
        { addListener: () => () => {}, dispatch, getState: () => state },
        { push: vi.fn(), replace: vi.fn() },
        'desktop',
        botGroupRouteTarget('desktop', 'g1', undefined, asked),
        true
      )
      expect(dispatch.mock.lastCall?.[0].type).toBe('SET_PARAMS')
      route.params = { ...route.params, ...dispatch.mock.lastCall?.[0].payload.params }
      const { threadId, roomOpen = '' } = route.params
      return botGroupScreenKey(
        { pathname: '/h/desktop/group/g1', ...(threadId ? { params: { threadId } } : {}) },
        roomOpen
      )
    }
    for (const asked of [undefined, 't1']) {
      const first = openedKey(asked)
      expect(openedKey(asked)).not.toBe(first)
    }
  })
})
