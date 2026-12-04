// @vitest-environment happy-dom

import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { RuntimeEnvironmentStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { useAppStore } from '@/store'
import type {
  LinearConnectionStatus,
  LinearWorkspace
} from '../../../../../shared/linear/workspace-types'
import { clearRuntimeEnvironmentConnectionGenerations } from '@/store/slices/runtime-status/runtime-status-connection-generation'
import { useHostLinearConnection } from './use-host-linear-connection'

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

it('reads the host once after a change it made, and never for a host the card has left', async () => {
  const card = renderHook(
    (props: { environmentId: string }) =>
      useHostLinearConnection({
        target: { kind: 'environment', environmentId: props.environmentId },
        available: true
      }),
    { initialProps: { environmentId: 'host-a' } }
  )
  await flush()
  expect(sent('host-a', 'linear.status')).toBe(1)

  await act(async () => {
    await card.result.current.test('ws-1')
  })
  expect(sent('host-a', 'linear.status')).toBe(2)

  const reply = (result: unknown) => ({ ok: true, result, _meta: { runtimeId: 'rt-host-a' } })
  hostCall.mockImplementationOnce(async () => reply({ ok: false, error: 'Linear is down' }))
  await act(async () => {
    await card.result.current.test('ws-1')
  })
  expect(sent('host-a', 'linear.status')).toBe(2)

  let answer: (value: unknown) => void = () => {}
  hostCall.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)))
  let added: Promise<unknown> = Promise.resolve()
  act(() => {
    added = card.result.current.connect('lin_api_test')
  })
  await flush()
  card.rerender({ environmentId: 'host-b' })
  await flush()
  answer(reply({ ok: true, viewer: workspace, workspace }))
  await act(async () => {
    await added
  })
  await flush()
  expect(sent('host-a', 'linear.status')).toBe(2)
  expect(sent('host-b', 'linear.status')).toBe(1)
})

it('shows only the latest-issued read of a host', async () => {
  const card = await renderCard('host-a')
  const answers: ((value: unknown) => void)[] = []
  hostCall.mockImplementation(({ method }: HostCall) =>
    method === 'linear.status'
      ? new Promise((resolve) => answers.push(resolve))
      : Promise.resolve({ ok: true, result: { ok: true, viewer: workspace, workspace } })
  )
  // Two changes in a row leave two follow-up reads out at once.
  await act(async () => {
    await card.result.current.connect('lin_api_test')
    await card.result.current.test('ws-1')
  })
  expect(answers).toHaveLength(2)

  answers[1]({ ok: true, result: { connected: false, viewer: null } })
  await flush()
  answers[0]({ ok: true, result: connected })
  await flush()
  expect(card.result.current.status.connected).toBe(false)
})

it('answers a change before its follow-up read does', async () => {
  const card = await renderCard('host-a')
  let answerRead: (value: unknown) => void = () => {}
  hostCall.mockImplementation(({ method }: HostCall) =>
    method === 'linear.status'
      ? new Promise((resolve) => (answerRead = resolve))
      : Promise.resolve({ ok: true, result: { ok: true, viewer: workspace, workspace } })
  )
  let added: { ok: boolean } = { ok: false }
  await act(async () => {
    added = await card.result.current.connect('lin_api_test')
  })
  expect(added.ok).toBe(true)
  expect(sent('host-a', 'linear.status')).toBe(2)
  answerRead({ ok: true, result: connected })
  await flush()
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
