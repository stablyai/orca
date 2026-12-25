import { describe, expect, it, vi } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../src/shared/execution-host/execution-host'
import { botGroupRoomPaneKey } from '../../../src/shared/bots/bot-notification-pane-keys'
import { MOBILE_DESKTOP_RELAY_RUNTIME_CAPABILITY } from '../../../src/shared/remote-runtime/relay/mobile-desktop-relay-contract'
import { BridgePageReaders } from '../mobile-web-shell/host-bridge/bridge-page-readers'
import { navigateToHostStackRoute } from '../navigation/host-stack-navigation'
import { isSameScreen } from '../navigation/host-stack-route-match'
import { getNotificationNavigationTarget } from '../notifications/navigation/notification-routing'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import {
  botGroupRoomClient,
  botGroupRoomKey,
  botGroupRouteHref,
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

  it('opens an SSH workspace’s room on the desktop and rejects invalid executionHost values', () => {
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
    expect(parseGroupRouteExecutionHost('ssh:lab')).toEqual({
      kind: 'local',
      executionHost: undefined
    })
    expect(parseGroupRouteExecutionHost('invalid')).toEqual({ kind: 'invalid' })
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

  it('takes an SSH workspace’s room for the desktop’s, but keeps its session apart', () => {
    const matches = (name: string, segments: Record<string, string>, focusedHost: string) =>
      isSameScreen(
        { name, params: { hostId: 'desktop', ...segments, executionHost: focusedHost } },
        { name, params: { hostId: 'desktop', ...segments } }
      )
    expect(matches('[hostId]/group/[groupId]', { groupId: 'g1' }, 'ssh:lab')).toBe(true)
    expect(matches('[hostId]/group/[groupId]', { groupId: 'g1' }, SERVER)).toBe(false)
    expect(matches('[hostId]/session/[worktreeId]', { worktreeId: 'w1' }, 'ssh:lab')).toBe(false)
  })

  it('clears the open thread when its main room opens in place', () => {
    const name = '[hostId]/group/[groupId]'
    const params = { hostId: 'desktop', groupId: 'g1', threadId: 't1' }
    const dispatch = vi.fn()
    const push = vi.fn()
    navigateToHostStackRoute(
      {
        addListener: () => () => {},
        dispatch,
        getState: () => ({
          routes: [
            { name: 'h', state: { key: 'host-stack', routes: [{ key: 'room', name, params }] } }
          ]
        })
      },
      { push, replace: push },
      'desktop',
      { name, params: { hostId: 'desktop', groupId: 'g1' } }
    )
    expect(dispatch).toHaveBeenCalledWith({
      type: 'SET_PARAMS',
      target: 'host-stack',
      source: 'room',
      payload: { params: { hostId: 'desktop', groupId: 'g1', threadId: '' } }
    })
    expect(push).not.toHaveBeenCalled()
  })
})
