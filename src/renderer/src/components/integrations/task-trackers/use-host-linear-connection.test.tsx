// @vitest-environment happy-dom

import { act, cleanup, renderHook } from '@testing-library/react'
import { StrictMode } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { RuntimeEnvironmentStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { useAppStore } from '@/store'
import type {
  LinearConnectionStatus,
  LinearWorkspace
} from '../../../../../shared/linear/workspace-types'
import { clearRuntimeEnvironmentConnectionGenerations } from '@/store/slices/runtime-status/runtime-status-connection-generation'
import { useHostLinearConnection } from './task-tracker-host-adapters'

type HostCall = { environmentId: string; method: string }

const { compatible, hostCall } = vi.hoisted(() => ({
  compatible: vi.fn(),
  hostCall: vi.fn<(call: HostCall) => Promise<unknown>>()
}))

vi.mock('@/runtime/rpc/compatibility/runtime-compatibility-probe', () => ({
  ensureRuntimeEnvironmentCompatible: (...args: unknown[]) => compatible(...args)
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-environment-call', () => ({
  callRuntimeEnvironmentWithRevision: (call: HostCall) => hostCall(call)
}))

function hostStatus(environmentId: string): RuntimeEnvironmentStatus {
  const status = {
    runtimeId: `rt-${environmentId}`,
    rendererGraphEpoch: 1,
    graphStatus: 'ready' as const,
    authoritativeWindowId: null,
    liveTabCount: 0,
    liveLeafCount: 0
  }
  return {
    status,
    checkedAt: 1,
    snapshot: {
      environmentId,
      pairingRevision: 1,
      sequence: 1,
      checkedAt: 1,
      status,
      verification: 'verified',
      transport: 'ready'
    }
  }
}

const workspace: LinearWorkspace = {
  id: 'ws-1',
  organizationId: 'org-1',
  organizationName: 'Host Org',
  displayName: 'Host Tester',
  email: null
}
const connected: LinearConnectionStatus = {
  connected: true,
  viewer: workspace,
  workspaces: [workspace]
}
/** `hostSettingWrites` as each host reports it: only host-a checks who asks for a credential change. */
const settingWrites: Record<string, string[] | undefined> = {
  'host-a': ['linear'],
  'host-old': undefined
}

function sent(environmentId: string, method: string): number {
  return hostCall.mock.calls.filter(
    ([call]) => call.environmentId === environmentId && call.method === method
  ).length
}

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

async function renderCard(environmentId: string) {
  const card = renderHook(() =>
    useHostLinearConnection({ target: { kind: 'environment', environmentId }, available: true })
  )
  await flush()
  return card
}

const localLinear = {
  status: vi.fn(async () => ({ connected: false, viewer: null })),
  connect: vi.fn(),
  disconnect: vi.fn(),
  testConnection: vi.fn()
}

beforeEach(() => {
  compatible.mockReset().mockResolvedValue(null)
  hostCall.mockReset().mockImplementation(async ({ environmentId, method }: HostCall) => {
    const result =
      method === 'settings.get'
        ? { settings: { hostSettingWrites: settingWrites[environmentId] } }
        : method === 'linear.status'
          ? connected
          : { ok: true, viewer: workspace, workspace }
    return { ok: true, result, _meta: { runtimeId: `rt-${environmentId}` } }
  })
  clearRuntimeEnvironmentConnectionGenerations()
  useAppStore.getState().retainRuntimeEnvironmentStatuses([])
  for (const host of ['host-a', 'host-b', 'host-old']) {
    useAppStore.getState().setRuntimeEnvironmentStatus(host, hostStatus(host))
  }
  Object.values(localLinear).forEach((call) => call.mockClear())
  vi.stubGlobal('api', { linear: localLinear })
  // @ts-expect-error -- happy-dom's window is the global the hook reads `window.api` from.
  window.api = { linear: localLinear }
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('sends every change to the picked host, never through the default-host actions', async () => {
  const connectLinear = vi.fn()
  const testLinearConnection = vi.fn()
  const disconnectLinearWorkspace = vi.fn()
  const checkLinearConnection = vi.fn(async () => {})
  useAppStore.setState({
    checkLinearConnection,
    connectLinear,
    testLinearConnection,
    disconnectLinearWorkspace
  })
  const card = await renderCard('host-a')
  expect(card.result.current.status.connected).toBe(true)

  await act(async () => {
    await card.result.current.connect('lin_api_test')
    await card.result.current.test('ws-1')
    await card.result.current.disconnect('ws-1')
  })

  expect(sent('host-a', 'linear.connect')).toBe(1)
  expect(sent('host-a', 'linear.testConnection')).toBe(1)
  expect(sent('host-a', 'linear.disconnect')).toBe(1)
  expect(hostCall.mock.calls.filter(([call]) => call.environmentId !== 'host-a')).toEqual([])
  for (const action of [
    checkLinearConnection,
    connectLinear,
    testLinearConnection,
    disconnectLinearWorkspace,
    localLinear.connect,
    localLinear.disconnect,
    localLinear.status
  ]) {
    expect(action).not.toHaveBeenCalled()
  }
})

it('shows each change from its own reply and reads the host only once', async () => {
  const card = await renderCard('host-a')
  const reply = (result: unknown) => ({ ok: true, result, _meta: { runtimeId: 'rt-host-a' } })

  await act(async () => {
    await card.result.current.disconnect('ws-1')
  })
  expect(card.result.current.status.connected).toBe(false)

  await act(async () => {
    await card.result.current.connect('lin_api_test')
  })
  expect(card.result.current.status.workspaces).toEqual([workspace])

  // A key the provider refuses is dropped by the host; a failed decryption changes nothing.
  hostCall.mockImplementationOnce(async () => reply({ ok: false, error: 'could not decrypt' }))
  await act(async () => {
    await card.result.current.test('ws-1')
  })
  expect(card.result.current.status.connected).toBe(true)
  hostCall.mockImplementationOnce(async () =>
    reply({ ok: false, error: 'Authentication required, not authenticated' })
  )
  await act(async () => {
    await card.result.current.test('ws-1')
  })
  expect(card.result.current.status.connected).toBe(false)
  expect(sent('host-a', 'linear.status')).toBe(1)
})

it('reads the host when React mounts the card twice', async () => {
  const card = renderHook(
    () =>
      useHostLinearConnection({
        target: { kind: 'environment', environmentId: 'host-a' },
        available: true
      }),
    { wrapper: StrictMode }
  )
  await flush()
  expect(card.result.current.checking).toBe(false)
  expect(card.result.current.status.connected).toBe(true)
})

it('replaces a legacy entry with the workspace a passing test files it under', async () => {
  const legacy = { ...workspace, id: 'legacy' }
  hostCall.mockImplementation(async ({ method }: HostCall) => ({
    ok: true,
    result:
      method === 'settings.get'
        ? { settings: { hostSettingWrites: ['linear'] } }
        : method === 'linear.status'
          ? { connected: true, viewer: legacy, workspaces: [legacy] }
          : { ok: true, viewer: workspace, workspace }
  }))
  const card = await renderCard('host-a')
  await act(async () => {
    await card.result.current.test('legacy')
  })
  expect(card.result.current.status.workspaces).toEqual([workspace])
})

it('drops a reply that arrives after the card has left its host', async () => {
  hostCall.mockImplementation(async ({ environmentId, method }: HostCall) => ({
    ok: true,
    result:
      method === 'settings.get'
        ? { settings: { hostSettingWrites: ['linear'] } }
        : environmentId === 'host-b'
          ? { connected: false, viewer: null }
          : connected
  }))
  const card = renderHook(
    (props: { environmentId: string }) =>
      useHostLinearConnection({
        target: { kind: 'environment', environmentId: props.environmentId },
        available: true
      }),
    { initialProps: { environmentId: 'host-a' } }
  )
  await flush()
  let answer: (value: unknown) => void = () => {}
  hostCall.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)))
  let removed: Promise<void> = Promise.resolve()
  act(() => {
    removed = card.result.current.disconnect('ws-1')
  })
  await flush()
  card.rerender({ environmentId: 'host-b' })
  await flush()
  card.rerender({ environmentId: 'host-a' })
  await flush()
  answer({ ok: true, result: { ok: true } })
  await act(() => removed)
  await flush()

  // The second visit shows what it read; the first visit's removal is not applied to it.
  expect(card.result.current.status.connected).toBe(true)
  expect(card.result.current.rechecking).toBe(false)
  expect(sent('host-a', 'linear.status')).toBe(2)
  expect(sent('host-b', 'linear.status')).toBe(1)
})

it('sends one opening read when the host is first seen ready while that read is out', async () => {
  useAppStore.getState().retainRuntimeEnvironmentStatuses([])
  const answers: ((value: unknown) => void)[] = []
  hostCall.mockImplementation(({ method }: HostCall) =>
    method === 'linear.status'
      ? new Promise((resolve) => answers.push(resolve))
      : Promise.resolve({ ok: true, result: { settings: { hostSettingWrites: ['linear'] } } })
  )
  const card = await renderCard('host-a')
  expect(answers).toHaveLength(1)

  act(() => useAppStore.getState().setRuntimeEnvironmentStatus('host-a', hostStatus('host-a')))
  await flush()
  expect(answers).toHaveLength(1)

  answers[0]({ ok: true, result: connected })
  await flush()
  expect(card.result.current.status.connected).toBe(true)
})

it('sends one read however often Re-check is pressed while it is out', async () => {
  const answers: ((value: unknown) => void)[] = []
  hostCall.mockImplementation(({ method }: HostCall) =>
    method === 'linear.status'
      ? new Promise((resolve) => answers.push(resolve))
      : Promise.resolve({ ok: true, result: { settings: { hostSettingWrites: ['linear'] } } })
  )
  const card = await renderCard('host-a')
  answers[0]({ ok: false, error: { code: 'failed', message: 'down' } })
  await flush()
  expect(card.result.current.rechecking).toBe(false)

  for (let press = 0; press < 5; press += 1) {
    act(() => card.result.current.recheck())
    await flush()
  }
  expect(answers).toHaveLength(2)
  expect(card.result.current.rechecking).toBe(true)

  answers[1]({ ok: true, result: connected })
  await flush()
  expect(card.result.current.rechecking).toBe(false)
  expect(card.result.current.status.connected).toBe(true)
})

it('offers no change or test on a host that does not say it checks who asks', async () => {
  const card = await renderCard('host-old')
  expect(card.result.current.status.connected).toBe(true)
  expect(card.result.current.writeBlockedNote).not.toBeNull()

  let added: { ok: boolean } = { ok: true }
  let tested: { ok: boolean } = { ok: true }
  await act(async () => {
    added = await card.result.current.connect('lin_api_test')
    tested = await card.result.current.test('ws-1')
    await card.result.current.disconnect('ws-1').catch(() => {})
  })

  expect(added.ok).toBe(false)
  expect(tested.ok).toBe(false)
  for (const method of ['linear.connect', 'linear.testConnection', 'linear.disconnect']) {
    expect(sent('host-old', method)).toBe(0)
  }
})

it('synchronizes connect and disconnect mutations across sibling hook instances on the same host', async () => {
  let remoteConnected = false
  hostCall.mockImplementation(async ({ method }: HostCall) => {
    if (method === 'settings.get') {
      return { ok: true, result: { settings: { hostSettingWrites: ['linear'] } } }
    }
    if (method === 'linear.status') {
      return { ok: true, result: remoteConnected ? connected : { connected: false, viewer: null } }
    }
    if (method === 'linear.connect') {
      remoteConnected = true
      return { ok: true, result: { ok: true, viewer: workspace, workspace } }
    }
    if (method === 'linear.disconnect') {
      remoteConnected = false
      return { ok: true, result: { ok: true } }
    }
    return { ok: true, result: {} }
  })
  const sidebar = await renderCard('host-a')
  const pane = await renderCard('host-a')
  expect(sidebar.result.current.status.connected).toBe(false)
  expect(pane.result.current.status.connected).toBe(false)

  await act(async () => {
    await pane.result.current.connect('lin_api_test')
  })
  expect(pane.result.current.status.connected).toBe(true)
  expect(sidebar.result.current.status.connected).toBe(true)

  await act(async () => {
    await pane.result.current.disconnect('ws-1')
  })
  expect(pane.result.current.status.connected).toBe(false)
  expect(sidebar.result.current.status.connected).toBe(false)
})

it('does not let a slow pre-connect sibling read overwrite a newer connect across siblings', async () => {
  let resolveSlowSidebarRead!: (value: unknown) => void
  let statusCalls = 0
  hostCall.mockImplementation(({ method }: HostCall) => {
    if (method === 'settings.get') {
      return Promise.resolve({ ok: true, result: { settings: { hostSettingWrites: ['linear'] } } })
    }
    if (method === 'linear.status') {
      statusCalls += 1
      if (statusCalls === 1) {
        return new Promise((resolve) => {
          resolveSlowSidebarRead = resolve
        })
      }
      return Promise.resolve({ ok: true, result: { connected: false, viewer: null } })
    }
    if (method === 'linear.connect') {
      return Promise.resolve({ ok: true, result: { ok: true, viewer: workspace, workspace } })
    }
    return Promise.resolve({ ok: true, result: {} })
  })
  const sidebar = await renderCard('host-a')
  const pane = await renderCard('host-a')
  expect(pane.result.current.checking).toBe(false)

  await act(async () => {
    await pane.result.current.connect('lin_api_test')
  })
  expect(pane.result.current.status.connected).toBe(true)
  expect(sidebar.result.current.status.connected).toBe(true)

  // Stale pre-connect read resolving later must not overwrite either sibling.
  await act(async () => {
    resolveSlowSidebarRead({ ok: true, result: { connected: false, viewer: null } })
    await flush()
  })
  expect(sidebar.result.current.status.connected).toBe(true)
  expect(pane.result.current.status.connected).toBe(true)
})
