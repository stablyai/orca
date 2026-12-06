// @vitest-environment happy-dom

import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { RuntimeEnvironmentStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import type {
  JiraConnectionStatus,
  JiraSite,
  JiraViewer
} from '../../../../../shared/jira/jira-types'
import { useAppStore } from '@/store'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { clearRuntimeEnvironmentConnectionGenerations } from '@/store/slices/runtime-status/runtime-status-connection-generation'
import { useHostJiraConnection } from './task-tracker-host-adapters'

type HostCall = {
  environmentId: string
  method: string
  expectedEnvironmentPairingRevision?: number
}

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

const viewer: JiraViewer = {
  accountId: 'acc-1',
  displayName: 'Host Jira User',
  email: 'jira@example.com'
}
const site: JiraSite = {
  id: 'site-1',
  siteUrl: 'https://host.atlassian.net',
  email: 'jira@example.com',
  displayName: 'Host Jira User',
  accountId: 'acc-1',
  authType: 'cloud'
}
const connected: JiraConnectionStatus = {
  connected: true,
  viewer,
  sites: [site],
  activeSiteId: site.id,
  selectedSiteId: site.id,
  supportsScopedTokens: true
}
const connectArgs = {
  siteUrl: 'https://host.atlassian.net',
  email: 'jira@example.com',
  apiToken: 'jira-token',
  authType: 'cloud' as const
}
const settingWrites: Record<string, string[] | undefined> = {
  'host-a': ['linear', 'jira'],
  // A host that shipped Linear host-scope but not Jira must still block Jira writes.
  'host-old': ['linear']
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
    useHostJiraConnection({ target: { kind: 'environment', environmentId }, available: true })
  )
  await flush()
  return card
}

const localJira = {
  status: vi.fn(async () => ({ connected: true, viewer, sites: [site] })),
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
        : method === 'jira.status'
          ? connected
          : method === 'jira.disconnect'
            ? { ok: true }
            : { ok: true, viewer }
    return { ok: true, result, _meta: { runtimeId: `rt-${environmentId}` } }
  })
  clearRuntimeEnvironmentConnectionGenerations()
  useAppStore.getState().retainRuntimeEnvironmentStatuses([])
  for (const host of ['host-a', 'host-b', 'host-old']) {
    useAppStore.getState().setRuntimeEnvironmentStatus(host, hostStatus(host))
  }
  replaceRuntimeEnvironmentRevisions([
    { id: 'host-a', createdAt: 1, pairingRevision: 7 },
    { id: 'host-b', createdAt: 1, pairingRevision: 2 },
    { id: 'host-old', createdAt: 1, pairingRevision: 3 }
  ])
  Object.values(localJira).forEach((call) => call.mockClear())
  vi.stubGlobal('api', { jira: localJira })
  // @ts-expect-error -- happy-dom's window is the global the hook reads `window.api` from.
  window.api = { jira: localJira }
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('sends Jira changes to the picked host, re-reads after connect, and never touches default-host actions', async () => {
  const checkJiraConnection = vi.fn(async () => {})
  const connectJira = vi.fn()
  const testJiraConnection = vi.fn()
  const disconnectJira = vi.fn()
  useAppStore.setState({ checkJiraConnection, connectJira, testJiraConnection, disconnectJira })

  let hostJiraStatus: JiraConnectionStatus = { connected: false, viewer: null }
  hostCall.mockImplementation(async ({ environmentId, method }: HostCall) => {
    if (method === 'settings.get') {
      return { ok: true, result: { settings: { hostSettingWrites: settingWrites[environmentId] } } }
    }
    if (method === 'jira.status') {
      return { ok: true, result: hostJiraStatus }
    }
    if (method === 'jira.connect') {
      hostJiraStatus = connected
      return { ok: true, result: { ok: true, viewer } }
    }
    if (method === 'jira.testConnection') {
      return { ok: true, result: { ok: true, viewer } }
    }
    return { ok: true, result: { ok: true } }
  })

  const card = await renderCard('host-a')
  expect(card.result.current.status.connected).toBe(false)
  expect(sent('host-a', 'jira.status')).toBe(1)

  await act(async () => {
    const res = await card.result.current.connect(connectArgs)
    expect(res).toEqual({ ok: true, viewer })
  })
  await flush()
  // jira.connect returns only a viewer; a single follow-up status read populates the stored site.
  expect(card.result.current.status.connected).toBe(true)
  expect(card.result.current.status.sites).toEqual([site])
  expect(sent('host-a', 'jira.status')).toBe(2)

  await act(async () => {
    const res = await card.result.current.test('site-1')
    expect(res).toEqual({ ok: true, viewer })
  })
  // testConnection is read-only and triggers no extra status read.
  expect(sent('host-a', 'jira.status')).toBe(2)

  await act(async () => {
    await card.result.current.disconnect('site-1')
  })
  expect(card.result.current.status.connected).toBe(false)
  expect(card.result.current.status.sites).toEqual([])
  expect(sent('host-a', 'jira.status')).toBe(2)

  expect(sent('host-a', 'jira.connect')).toBe(1)
  expect(sent('host-a', 'jira.testConnection')).toBe(1)
  expect(sent('host-a', 'jira.disconnect')).toBe(1)
  for (const method of ['jira.connect', 'jira.testConnection', 'jira.disconnect']) {
    const call = hostCall.mock.calls.find(
      ([entry]) => entry.environmentId === 'host-a' && entry.method === method
    )?.[0]
    expect(call?.expectedEnvironmentPairingRevision).toBe(7)
  }
  for (const action of [
    checkJiraConnection,
    connectJira,
    testJiraConnection,
    disconnectJira,
    localJira.status,
    localJira.connect,
    localJira.disconnect,
    localJira.testConnection
  ]) {
    expect(action).not.toHaveBeenCalled()
  }
})

it('shows read-only status and blocks connect/test/disconnect on an older host without jira in hostSettingWrites', async () => {
  const card = await renderCard('host-old')
  expect(card.result.current.status.connected).toBe(true)
  expect(card.result.current.status.sites).toEqual([site])
  expect(card.result.current.writeBlockedNote).toContain('Update Orca on')
  expect(card.result.current.writeBlockedNote).toContain('Jira access')

  let added: { ok: boolean } = { ok: true }
  let tested: { ok: boolean } = { ok: true }
  let disconnectError: unknown = null
  await act(async () => {
    added = await card.result.current.connect(connectArgs)
    tested = await card.result.current.test('site-1')
    await card.result.current.disconnect('site-1').catch((error) => {
      disconnectError = error
    })
  })

  expect(added.ok).toBe(false)
  expect(tested.ok).toBe(false)
  expect(disconnectError).toBeInstanceOf(Error)
  for (const method of ['jira.connect', 'jira.testConnection', 'jira.disconnect']) {
    expect(sent('host-old', method)).toBe(0)
  }
})

it('shows unavailable without leaking local Jira status when the picked host is unreachable', async () => {
  useAppStore.setState({ jiraStatus: connected, jiraStatusChecked: true })
  hostCall.mockImplementation(async ({ method }: HostCall) =>
    method === 'jira.status'
      ? { ok: false, error: { code: 'failed', message: 'host down' } }
      : { ok: true, result: { settings: { hostSettingWrites: ['linear', 'jira'] } } }
  )

  const card = await renderCard('host-a')
  expect(card.result.current.status.connected).toBe(false)
  expect(card.result.current.status.sites).toBeUndefined()
  expect(card.result.current.unreachableNote).toContain("Couldn't read Jira access")

  let added: { ok: boolean } = { ok: true }
  await act(async () => {
    added = await card.result.current.connect(connectArgs)
  })
  expect(added.ok).toBe(false)
  expect(sent('host-a', 'jira.connect')).toBe(0)
  expect(localJira.status).not.toHaveBeenCalled()
})

it('drops a late Jira connect reply and skips its status re-read after switching hosts', async () => {
  let resolveConnect: (value: unknown) => void = () => {}
  hostCall.mockImplementation(({ environmentId, method }: HostCall) => {
    if (method === 'settings.get') {
      return Promise.resolve({
        ok: true,
        result: { settings: { hostSettingWrites: ['linear', 'jira'] } }
      })
    }
    if (method === 'jira.connect') {
      return new Promise((resolve) => {
        resolveConnect = resolve
      })
    }
    return Promise.resolve({
      ok: true,
      result: environmentId === 'host-b' ? { connected: false, viewer: null } : connected
    })
  })

  const card = renderHook(
    (props: { environmentId: string }) =>
      useHostJiraConnection({
        target: { kind: 'environment', environmentId: props.environmentId },
        available: true
      }),
    { initialProps: { environmentId: 'host-a' } }
  )
  await flush()

  let pendingConnect: Promise<unknown> = Promise.resolve()
  act(() => {
    pendingConnect = card.result.current.connect(connectArgs)
  })
  await flush()
  card.rerender({ environmentId: 'host-b' })
  await flush()
  resolveConnect({ ok: true, result: { ok: true, viewer } })
  await act(async () => {
    await pendingConnect
  })
  await flush()

  expect(card.result.current.status.connected).toBe(false)
  expect(sent('host-a', 'jira.status')).toBe(1)
  expect(sent('host-b', 'jira.status')).toBe(1)
})
