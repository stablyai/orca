// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { isValidElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type { KnownRuntimeEnvironment } from '#shared/remote-runtime/host-catalog/runtime-environment-schemas'
import {
  runtimeEnvironmentStatusFromSnapshot,
  type RuntimeEnvironmentStatus
} from '#shared/remote-runtime/host-status/runtime-host-status'
import { RUNTIME_CAPABILITIES } from '#shared/remote-runtime/protocol/protocol-version'
import type { RuntimeStatus } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { useAppStore } from '@/store'
import type { NativeChatStructuredViewProps } from '../native-chat-view-types'
import { useMovedChatPictures } from './moved-chat-pictures'
import { useNativeChatMoveNote, useNativeChatMovedPlace } from './use-native-chat-moved-place'

const useMovedPlace = (props: ReturnType<typeof movedPlaceProps>) =>
  useNativeChatMovedPlace(
    { ...props, agentLabel: 'Claude' },
    null,
    useNativeChatMoveNote(props.sessionId, props.target)
  )

type MovedNote = {
  movedTo?: {
    installationId: string
    sessionId: string
    label: string
    state: 'locked' | 'moved'
  }
  movedFrom?: string
}

type Outage = { kind: 'offline'; canReconnect: boolean } | null

const mocks = vi.hoisted(() => {
  const naming = new Map<string, MovedNote>()
  const feedListeners = new Set<() => void>()
  const state: {
    naming: Map<string, MovedNote>
    feedListeners: Set<() => void>
    subscribeRuntimeRpc: ReturnType<typeof vi.fn>
    followMovedChat: ReturnType<typeof vi.fn>
    runChatMove: ReturnType<typeof vi.fn>
    showChatOpenUnavailable: ReturnType<typeof vi.fn>
    outage: Outage
  } = {
    naming,
    feedListeners,
    subscribeRuntimeRpc: vi.fn(),
    followMovedChat: vi.fn(),
    runChatMove: vi.fn(),
    showChatOpenUnavailable: vi.fn(),
    outage: null
  }
  return state
})

vi.mock('../session/status/structured-agent-session-status-hooks', () => ({
  useSessionFeed: () => ({
    feed: { getNamingSnapshot: () => mocks.naming },
    subscribe: (listener: () => void) => {
      mocks.feedListeners.add(listener)
      return () => {
        mocks.feedListeners.delete(listener)
      }
    }
  })
}))

vi.mock('../host-access/use-native-chat-host-outage', () => ({
  useNativeChatHostOutage: () => mocks.outage
}))

vi.mock('@/runtime/native-chat/status/native-chat-host-outage-latch', () => ({
  retainNativeChatHostOutage: () => () => {}
}))

vi.mock('@/runtime/rpc/subscriptions/runtime-rpc-subscribe', () => ({
  subscribeRuntimeRpc: mocks.subscribeRuntimeRpc
}))

vi.mock('./follow-moved-chat', () => ({
  followMovedChat: mocks.followMovedChat
}))

vi.mock('@/runtime/native-chat/chat-move-runs', () => ({
  clearChatMoveRun: () => {},
  readChatMoveRun: () => undefined,
  runChatMove: mocks.runChatMove,
  subscribeChatMoveRuns: () => () => {}
}))

vi.mock('@/lib/agent-session/open/chat-open-failure-toast', () => ({
  showChatOpenUnavailable: mocks.showChatOpenUnavailable
}))

const DEST_INSTALL = 'dest-install-1'
const DEST_ENV = 'env-dest'
const SOURCE_ENV = 'env-source'
const FIXED_TIME = 1_700_000_000_000

type HostEntry = {
  environment: KnownRuntimeEnvironment
  entry: RuntimeEnvironmentStatus
}

function runtimeStatusEntry(
  environmentId: string,
  connected: boolean,
  capabilities: string[],
  installationId?: string
): HostEntry {
  const status: RuntimeStatus = {
    runtimeId: `rt-${environmentId}`,
    rendererGraphEpoch: 1,
    graphStatus: 'ready',
    authoritativeWindowId: 1,
    liveTabCount: 0,
    liveLeafCount: 0,
    runtimeProtocolVersion: 3,
    appVersion: '1.5.0',
    hostPlatform: 'linux',
    capabilities,
    ...(installationId ? { hostDescriptor: { installationId } } : {})
  }
  const environment: KnownRuntimeEnvironment = {
    id: environmentId,
    name: environmentId === DEST_ENV ? 'Desk Mac' : 'Source Mac',
    createdAt: FIXED_TIME,
    updatedAt: FIXED_TIME,
    lastUsedAt: null,
    runtimeId: status.runtimeId,
    installationId,
    endpoints: [
      {
        id: 'ep-1',
        kind: 'websocket',
        label: 'Local',
        endpoint: 'ws://127.0.0.1:4321',
        deviceToken: 'tok-1',
        publicKeyB64: 'cHViLWtleS0x'
      }
    ],
    preferredEndpointId: 'ep-1'
  }
  return {
    environment,
    entry: runtimeEnvironmentStatusFromSnapshot({
      environmentId,
      pairingRevision: 1,
      sequence: 1,
      checkedAt: FIXED_TIME,
      status,
      verification: connected ? 'verified' : 'unavailable',
      transport: connected ? 'ready' : 'disconnected'
    })
  }
}

function setStoreHosts(entries: HostEntry[]) {
  useAppStore.setState({
    ownLineageInstallationId: 'local-install',
    runtimeEnvironmentCatalogHydrated: true,
    runtimeEnvironments: entries.map((e) => e.environment),
    runtimeStatusByEnvironmentId: new Map(entries.map((e) => [e.environment.id, e.entry]))
  })
}

function movedPlaceProps(
  sessionId: string,
  tabId: string,
  target: RuntimeClientTarget
): Omit<NativeChatStructuredViewProps, 'mode'> {
  return {
    sessionId,
    tabId,
    target,
    agent: 'claude',
    isVisible: true,
    isFocusedGroup: true
  }
}

type ActionButtonProps = {
  label?: string
  disabled?: boolean
  onClick?: () => void
}

function isActionButtonProps(value: unknown): value is ActionButtonProps {
  return typeof value === 'object' && value !== null
}

function statusButtonProps(
  result: ReturnType<typeof useNativeChatMovedPlace>
): ActionButtonProps | undefined {
  const status = result?.notices[0]?.action?.status
  return isValidElement(status) && isActionButtonProps(status.props) ? status.props : undefined
}

describe('useNativeChatMovedPlace', () => {
  beforeEach(() => {
    mocks.naming.clear()
    mocks.feedListeners.clear()
    mocks.subscribeRuntimeRpc.mockReset()
    mocks.followMovedChat.mockReset()
    mocks.followMovedChat.mockResolvedValue('opened')
    mocks.runChatMove.mockReset()
    mocks.showChatOpenUnavailable.mockReset()
    mocks.outage = null
    setStoreHosts([])
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: { runtime: { getStatus: vi.fn(async () => ({ machineName: 'This Mac' })) } }
    })
  })

  afterEach(() => {
    cleanup()
    Reflect.deleteProperty(window, 'api')
  })

  it('scopes pending copy state to the chat that started it when switching chats in a reused slot (Kz0uJ)', async () => {
    mocks.naming.set('chat-a', {
      movedTo: {
        installationId: DEST_INSTALL,
        sessionId: 'dest-a',
        label: 'Desk Mac',
        state: 'moved'
      }
    })
    mocks.naming.set('chat-b', {
      movedTo: {
        installationId: DEST_INSTALL,
        sessionId: 'dest-b',
        label: 'Desk Mac',
        state: 'moved'
      }
    })

    let emitEvent: ((frame: unknown) => void) | undefined
    mocks.subscribeRuntimeRpc.mockImplementation(async (_target, _method, _params, handlers) => {
      emitEvent = handlers.onEvent
      return { unsubscribe: () => {} }
    })

    const target: RuntimeClientTarget = { kind: 'local' }
    const { result, rerender } = renderHook(
      ({ sessionId }: { sessionId: string }) =>
        useMovedPlace(movedPlaceProps(sessionId, 'tab-1', target)),
      { initialProps: { sessionId: 'chat-a' } }
    )

    const actionA = result.current?.notices[0]?.action
    expect(actionA?.label).toBe('Continue in a copy')
    expect(actionA?.disabled).toBe(false)

    act(() => {
      actionA?.onClick()
    })
    expect(result.current?.notices[0]?.action?.disabled).toBe(true)

    rerender({ sessionId: 'chat-b' })
    expect(result.current?.notices[0]?.action?.label).toBe('Continue in a copy')
    expect(result.current?.notices[0]?.action?.disabled).toBe(false)

    rerender({ sessionId: 'chat-a' })
    expect(result.current?.notices[0]?.action?.disabled).toBe(true)

    await act(async () => {
      emitEvent?.({ copyId: 'copy-a' })
      await Promise.resolve()
    })
    expect(result.current?.notices[0]?.action?.disabled).toBe(false)
  })

  it('gates Continue in a copy on the chat runtime copy capability (Kz0uO)', () => {
    mocks.naming.set('chat-moved', {
      movedTo: {
        installationId: DEST_INSTALL,
        sessionId: 'dest-1',
        label: 'Desk Mac',
        state: 'moved'
      }
    })
    mocks.naming.set('chat-locked', {
      movedTo: {
        installationId: DEST_INSTALL,
        sessionId: 'dest-2',
        label: 'Desk Mac',
        state: 'locked'
      }
    })
    mocks.outage = { kind: 'offline', canReconnect: true }

    setStoreHosts([runtimeStatusEntry(SOURCE_ENV, true, ['chat.move.v1'])])
    const remoteTarget: RuntimeClientTarget = { kind: 'environment', environmentId: SOURCE_ENV }

    const movedHook = renderHook(() =>
      useMovedPlace(movedPlaceProps('chat-moved', 'tab-1', remoteTarget))
    )
    expect(movedHook.result.current?.notices[0]?.action).toBeUndefined()

    const lockedHook = renderHook(() =>
      useMovedPlace(movedPlaceProps('chat-locked', 'tab-2', remoteTarget))
    )
    expect(statusButtonProps(lockedHook.result.current)).toBeUndefined()

    act(() => {
      setStoreHosts([runtimeStatusEntry(SOURCE_ENV, true, ['chat.move.v1', 'chat.move.copy.v1'])])
    })
    expect(movedHook.result.current?.notices[0]?.action?.label).toBe('Continue in a copy')
    expect(statusButtonProps(lockedHook.result.current)?.label).toBe('Continue in a copy')
    expect(RUNTIME_CAPABILITIES).toContain('chat.move.copy.v1')
  })

  it('offers Continue in a copy when state is moved and destination has an outage, while keeping auto-open when reachable (Kz0uS)', () => {
    mocks.naming.set('chat-moved', {
      movedTo: {
        installationId: DEST_INSTALL,
        sessionId: 'dest-1',
        label: 'Desk Mac',
        state: 'moved'
      }
    })
    setStoreHosts([runtimeStatusEntry(DEST_ENV, false, ['chat.move.v1'], DEST_INSTALL)])
    mocks.outage = { kind: 'offline', canReconnect: true }

    const target: RuntimeClientTarget = { kind: 'local' }
    const { result, rerender } = renderHook(() =>
      useMovedPlace(movedPlaceProps('chat-moved', 'tab-1', target))
    )

    expect(result.current?.notices).toHaveLength(1)
    expect(result.current?.notices[0]?.action?.label).toBe('Connect')
    expect(statusButtonProps(result.current)?.label).toBe('Continue in a copy')
    expect(mocks.followMovedChat).not.toHaveBeenCalled()

    // Destination becomes reachable: notice hides and automatic opening runs.
    mocks.outage = null
    act(() => {
      setStoreHosts([runtimeStatusEntry(DEST_ENV, true, ['chat.move.v1'], DEST_INSTALL)])
      rerender()
    })
    expect(result.current?.notices).toEqual([])
    expect(mocks.followMovedChat).toHaveBeenCalledWith(
      { sessionId: 'chat-moved', tabId: 'tab-1' },
      'dest-1',
      { kind: 'environment', environmentId: DEST_ENV }
    )
  })

  it('keeps the copy notice and disabled copy button when outage clears mid-copy on a locked chat (Kz0uW)', async () => {
    mocks.naming.set('chat-locked', {
      movedTo: {
        installationId: DEST_INSTALL,
        sessionId: 'dest-1',
        label: 'Desk Mac',
        state: 'locked'
      }
    })
    setStoreHosts([runtimeStatusEntry(DEST_ENV, false, ['chat.move.v1'], DEST_INSTALL)])
    mocks.outage = { kind: 'offline', canReconnect: true }

    let emitEvent: ((frame: unknown) => void) | undefined
    mocks.subscribeRuntimeRpc.mockImplementation(async (_target, _method, _params, handlers) => {
      emitEvent = handlers.onEvent
      return { unsubscribe: () => {} }
    })

    const target: RuntimeClientTarget = { kind: 'local' }
    const { result, rerender } = renderHook(() =>
      useMovedPlace(movedPlaceProps('chat-locked', 'tab-1', target))
    )

    const initialCopy = statusButtonProps(result.current)
    expect(initialCopy?.label).toBe('Continue in a copy')
    expect(initialCopy?.disabled).toBe(false)

    act(() => {
      initialCopy?.onClick?.()
    })
    expect(statusButtonProps(result.current)?.disabled).toBe(true)

    // Destination reconnects before copy settles: outage clears, connected becomes true.
    mocks.outage = null
    act(() => {
      setStoreHosts([runtimeStatusEntry(DEST_ENV, true, ['chat.move.v1'], DEST_INSTALL)])
      rerender()
    })

    expect(result.current?.notices[0]?.text).toContain('Can’t reach')
    expect(result.current?.notices[0]?.action?.disabled).toBe(true)
    const copyWhileReconnected = statusButtonProps(result.current)
    expect(copyWhileReconnected?.label).toBe('Continue in a copy')
    expect(copyWhileReconnected?.disabled).toBe(true)
    expect(mocks.runChatMove).not.toHaveBeenCalled()

    await act(async () => {
      emitEvent?.({ copyId: 'copy-1' })
      await Promise.resolve()
    })
    expect(mocks.runChatMove).toHaveBeenCalledWith(expect.objectContaining({ action: 'resolve' }))
  })

  it('offers capability-gated Continue in a copy on retry after follow failure and keeps it disabled across reconnect mid-copy', async () => {
    mocks.naming.set('chat-moved', {
      movedTo: {
        installationId: DEST_INSTALL,
        sessionId: 'dest-1',
        label: 'Desk Mac',
        state: 'moved'
      }
    })
    mocks.followMovedChat.mockResolvedValueOnce('failed')
    setStoreHosts([
      runtimeStatusEntry(SOURCE_ENV, true, ['chat.move.v1']),
      runtimeStatusEntry(DEST_ENV, true, ['chat.move.v1'], DEST_INSTALL)
    ])

    let emitEvent: ((frame: unknown) => void) | undefined
    mocks.subscribeRuntimeRpc.mockImplementation(async (_target, _method, _params, handlers) => {
      emitEvent = handlers.onEvent
      return { unsubscribe: () => {} }
    })

    const remoteTarget: RuntimeClientTarget = { kind: 'environment', environmentId: SOURCE_ENV }
    const { result, rerender } = renderHook(() =>
      useMovedPlace(movedPlaceProps('chat-moved', 'tab-1', remoteTarget))
    )

    await act(async () => {
      await Promise.resolve()
    })
    expect(result.current?.notices[0]?.action?.label).toBe('Try again')
    expect(statusButtonProps(result.current)).toBeUndefined()

    act(() => {
      setStoreHosts([
        runtimeStatusEntry(SOURCE_ENV, true, ['chat.move.v1', 'chat.move.copy.v1']),
        runtimeStatusEntry(DEST_ENV, true, ['chat.move.v1'], DEST_INSTALL)
      ])
    })
    expect(result.current?.notices[0]?.action?.label).toBe('Try again')
    const copyButton = statusButtonProps(result.current)
    expect(copyButton?.label).toBe('Continue in a copy')
    expect(copyButton?.disabled).toBe(false)
    expect(result.current?.notices[0]?.action?.disabled).toBe(false)

    act(() => {
      copyButton?.onClick?.()
    })
    expect(result.current?.notices[0]?.action?.label).toBe('Try again')
    expect(result.current?.notices[0]?.action?.disabled).toBe(true)
    expect(statusButtonProps(result.current)?.disabled).toBe(true)

    // Lookup clears on disconnect and destination reconnects before copy settles.
    act(() => {
      setStoreHosts([
        runtimeStatusEntry(SOURCE_ENV, true, ['chat.move.v1', 'chat.move.copy.v1']),
        runtimeStatusEntry(DEST_ENV, false, ['chat.move.v1'], DEST_INSTALL)
      ])
      rerender()
    })
    act(() => {
      setStoreHosts([
        runtimeStatusEntry(SOURCE_ENV, true, ['chat.move.v1', 'chat.move.copy.v1']),
        runtimeStatusEntry(DEST_ENV, true, ['chat.move.v1'], DEST_INSTALL)
      ])
      rerender()
    })
    expect(result.current?.notices).toHaveLength(1)
    expect(result.current?.notices[0]?.action?.disabled).toBe(true)
    expect(statusButtonProps(result.current)?.label).toBe('Continue in a copy')
    expect(statusButtonProps(result.current)?.disabled).toBe(true)
    expect(mocks.followMovedChat).toHaveBeenCalledTimes(1)

    await act(async () => {
      emitEvent?.({ copyId: 'copy-1' })
      await Promise.resolve()
    })
    expect(mocks.followMovedChat).toHaveBeenCalledWith(
      { sessionId: 'chat-moved' },
      'copy-1',
      remoteTarget
    )
  })
})

it.each([
  ['once', 'orca:moved-from', 'B'],
  ['more than once', 'orca:moved-from-again', undefined]
])('names the computer a missing picture is on after moving %s', (_, itemId, computer) => {
  const items = [
    {
      itemId,
      revision: 1,
      sequence: 2,
      observedAt: 1,
      body: { kind: 'status' as const, presentation: 'moved-from', text: 'Moved from B' }
    }
  ]
  const { result } = renderHook(() => useMovedChatPictures(true, items))
  expect(result.current?.computer).toBe(computer)
})
