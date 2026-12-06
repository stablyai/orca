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
import { jiraDisconnectForTarget } from '@/runtime/jira/runtime-jira-client'
import { jiraStatusForTarget } from '@/runtime/jira/runtime-jira-project-client'

type HostCall = {
  environmentId: string
  method: string
  expectedEnvironmentPairingRevision?: number
}

const { compatible, hostCall, clearImageCache } = vi.hoisted(() => ({
  compatible: vi.fn(),
  hostCall: vi.fn<(call: HostCall) => Promise<unknown>>(),
  clearImageCache: vi.fn()
}))

vi.mock('@/runtime/rpc/compatibility/runtime-compatibility-probe', () => ({
  ensureRuntimeEnvironmentCompatible: (...args: unknown[]) => compatible(...args)
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-environment-call', () => ({
  callRuntimeEnvironmentWithRevision: (call: HostCall) => hostCall(call)
}))
vi.mock('@/runtime/jira/runtime-jira-image-cache', () => ({
  clearJiraImageCache: (...args: unknown[]) => clearImageCache(...args)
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
  clearImageCache.mockReset()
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

it('resets hostKey, re-reads capability/status, and pins the checked revision on same-id re-pair', async () => {
  const card = await renderCard('host-a')
  const firstHostKey = card.result.current.hostKey
  const staleDisconnect = card.result.current.disconnect

  hostCall.mockImplementation(async ({ method }: HostCall) =>
    method === 'settings.get'
      ? { ok: true, result: { settings: { hostSettingWrites: ['linear'] } } }
      : method === 'jira.status'
        ? { ok: true, result: { connected: false, viewer: null } }
        : { ok: true, result: { ok: true } }
  )
  act(() => {
    replaceRuntimeEnvironmentRevisions([{ id: 'host-a', createdAt: 1, pairingRevision: 8 }], {
      retired: ['host-a'],
      sameHost: []
    })
  })
  await flush()

  expect(card.result.current.hostKey).not.toBe(firstHostKey)
  expect(card.result.current.status.connected).toBe(false)
  expect(card.result.current.writeBlockedNote).not.toBeNull()

  // A stale handler captured before the re-pair stays pinned to rev 7, never rev 8.
  await act(async () => {
    await staleDisconnect('site-1')
  })
  const disconnectCall = hostCall.mock.calls.find(
    ([entry]) => entry.environmentId === 'host-a' && entry.method === 'jira.disconnect'
  )?.[0]
  expect(disconnectCall?.expectedEnvironmentPairingRevision).toBe(7)
})

it('awaits post-connect status refresh so a concurrent Test cannot drop the newly connected site', async () => {
  const site2: JiraSite = { ...site, id: 'site-2', displayName: 'Second Site' }
  let resolveRefresh: (value: unknown) => void = () => {}
  let statusCalls = 0
  hostCall.mockImplementation(({ method }: HostCall) => {
    if (method === 'settings.get') {
      return Promise.resolve({
        ok: true,
        result: { settings: { hostSettingWrites: ['linear', 'jira'] } }
      })
    }
    if (method === 'jira.status') {
      statusCalls += 1
      return statusCalls === 1
        ? Promise.resolve({ ok: true, result: connected })
        : new Promise((resolve) => {
            resolveRefresh = resolve
          })
    }
    return Promise.resolve({ ok: true, result: { ok: true, viewer } })
  })

  const card = await renderCard('host-a')
  let connectSettled = false
  let pendingConnect: Promise<unknown> = Promise.resolve()
  act(() => {
    pendingConnect = card.result.current.connect(connectArgs).then((res) => {
      connectSettled = true
      return res
    })
  })
  await flush()
  // Dialog stays waiting while the post-connect status refresh is in flight; Test settles first.
  expect(connectSettled).toBe(false)
  await act(async () => {
    await card.result.current.test('site-1')
  })
  resolveRefresh({ ok: true, result: { ...connected, sites: [site, site2] } })
  await act(async () => {
    await pendingConnect
  })
  expect(connectSettled).toBe(true)
  expect(card.result.current.status.sites).toEqual([site, site2])
})

it('joins an in-flight jira.status read across rapid A -> B -> A host switches', async () => {
  let resolveHostA: (value: unknown) => void = () => {}
  hostCall.mockImplementation(({ environmentId, method }: HostCall) => {
    if (method === 'settings.get') {
      return Promise.resolve({
        ok: true,
        result: { settings: { hostSettingWrites: ['linear', 'jira'] } }
      })
    }
    if (environmentId === 'host-a') {
      return new Promise((resolve) => {
        resolveHostA = resolve
      })
    }
    return Promise.resolve({ ok: true, result: { connected: false, viewer: null } })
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
  card.rerender({ environmentId: 'host-b' })
  await flush()
  card.rerender({ environmentId: 'host-a' })
  await flush()

  expect(sent('host-a', 'jira.status')).toBe(1)
  resolveHostA({ ok: true, result: connected })
  await flush()
  expect(card.result.current.status.connected).toBe(true)
})

it('scopes Jira image cache eviction to the disconnected host after the RPC succeeds and hides status when unreachable', async () => {
  hostCall.mockImplementation(async ({ method }: HostCall) => {
    if (method === 'settings.get') {
      return { ok: true, result: { settings: { hostSettingWrites: ['linear', 'jira'] } } }
    }
    if (method === 'jira.status') {
      return { ok: true, result: { ...connected, credentialProtection: 'plaintext' } }
    }
    return { ok: false, error: { code: 'failed', message: 'refused' } }
  })

  const card = await renderCard('host-a')
  expect(card.result.current.status.credentialProtection).toBe('plaintext')
  await act(async () => {
    await card.result.current.disconnect('site-1').catch(() => {})
  })
  expect(clearImageCache).not.toHaveBeenCalled()

  hostCall.mockImplementationOnce(async () => ({ ok: true, result: { ok: true } }))
  await act(async () => {
    await card.result.current.disconnect('site-1')
  })
  expect(clearImageCache).toHaveBeenCalledTimes(1)
  expect(clearImageCache).toHaveBeenCalledWith('host-a')

  // Contact loss hides credentialProtection rather than rendering it on an Unavailable card.
  act(() => {
    useAppStore.getState().setRuntimeEnvironmentStatus('host-a', {
      ...hostStatus('host-a'),
      snapshot: { ...hostStatus('host-a').snapshot!, transport: 'disconnected' }
    })
  })
  await flush()
  expect(card.result.current.unreachableNote).not.toBeNull()
  expect(card.result.current.status.credentialProtection).toBeUndefined()
})

it('invalidates same-revision pre-disconnect status reads and ignores late replies from a retired pairing', async () => {
  let resolvePreDisconnectStatus: (value: unknown) => void = () => {}
  let resolveRev8Status: (value: unknown) => void = () => {}
  let resolveLateDisconnect: (value: unknown) => void = () => {}
  let statusCalls = 0
  let disconnectCalls = 0
  hostCall.mockImplementation(({ method }: HostCall) => {
    if (method === 'jira.status') {
      statusCalls += 1
      if (statusCalls === 1) {
        return new Promise((resolve) => {
          resolvePreDisconnectStatus = resolve
        })
      }
      if (statusCalls === 2) {
        return Promise.resolve({ ok: true, result: { connected: false, viewer: null } })
      }
      return new Promise((resolve) => {
        resolveRev8Status = resolve
      })
    }
    disconnectCalls += 1
    if (disconnectCalls === 1) {
      return Promise.resolve({ ok: true, result: { ok: true } })
    }
    return new Promise((resolve) => {
      resolveLateDisconnect = resolve
    })
  })

  const target = { kind: 'environment', environmentId: 'host-a' } as const
  // Same-revision invalidation: rev-7 disconnect invalidates the in-flight rev-7 status read.
  const oldRead = jiraStatusForTarget(target)
  await jiraDisconnectForTarget(target, 'site-1', { expectedEnvironmentPairingRevision: 7 })
  const postDisconnectRead = await jiraStatusForTarget(target)
  expect(postDisconnectRead.connected).toBe(false)
  expect(statusCalls).toBe(2)
  expect(clearImageCache).toHaveBeenCalledTimes(1)
  clearImageCache.mockClear()

  // Late rev-7 disconnect reply after re-pair to rev 8 must neither clear rev-8 cache nor drop rev-8 in-flight status.
  const pendingLateDisconnect = jiraDisconnectForTarget(target, 'site-1', {
    expectedEnvironmentPairingRevision: 7
  })
  await flush()
  replaceRuntimeEnvironmentRevisions([{ id: 'host-a', createdAt: 1, pairingRevision: 8 }], {
    retired: ['host-a'],
    sameHost: []
  })
  const rev8Read1 = jiraStatusForTarget(target)
  await flush()
  expect(statusCalls).toBe(3)
  resolveLateDisconnect({ ok: true, result: { ok: true } })
  await pendingLateDisconnect
  expect(clearImageCache).not.toHaveBeenCalled()
  // A second rev-8 status call still joins rev8Read1 (not invalidated by the retired rev-7 reply).
  const rev8Read2 = jiraStatusForTarget(target)
  await flush()
  expect(statusCalls).toBe(3)

  resolvePreDisconnectStatus({ ok: true, result: connected })
  resolveRev8Status({ ok: true, result: connected })
  await Promise.all([oldRead, rev8Read1, rev8Read2])
})

it('prevents an older post-connect snapshot from resurrecting a concurrently disconnected site and refreshes plaintext protection on multi-site disconnect', async () => {
  const site2: JiraSite = { ...site, id: 'site-2', displayName: 'Second Site' }
  const twoSitesPlaintext: JiraConnectionStatus = {
    ...connected,
    sites: [site, site2],
    credentialProtection: 'plaintext'
  }
  let resolvePostConnectStatus: (value: unknown) => void = () => {}
  let statusCalls = 0
  hostCall.mockImplementation(({ method }: HostCall) => {
    if (method === 'settings.get') {
      return Promise.resolve({
        ok: true,
        result: { settings: { hostSettingWrites: ['linear', 'jira'] } }
      })
    }
    if (method === 'jira.status') {
      statusCalls += 1
      if (statusCalls === 1) {
        return Promise.resolve({ ok: true, result: connected })
      }
      if (statusCalls === 2) {
        return new Promise((resolve) => {
          resolvePostConnectStatus = resolve
        })
      }
      return Promise.resolve({
        ok: true,
        result: { ...connected, sites: [site2], credentialProtection: null }
      })
    }
    return Promise.resolve({ ok: true, result: { ok: true, viewer } })
  })

  const card = await renderCard('host-a')
  let pendingConnect: Promise<unknown> = Promise.resolve()
  act(() => {
    pendingConnect = card.result.current.connect(connectArgs)
  })
  await flush()
  // Disconnect site-1 while connect's post-connect status snapshot [site-1, site-2] is still in flight.
  await act(async () => {
    await card.result.current.disconnect('site-1')
  })
  expect(card.result.current.status.connected).toBe(false)
  resolvePostConnectStatus({ ok: true, result: twoSitesPlaintext })
  await act(async () => {
    await pendingConnect
  })
  // Older snapshot must not resurrect site-1.
  expect(card.result.current.status.connected).toBe(false)

  // Multi-site plaintext disconnect re-reads so the remaining sealed site drops the plaintext flag.
  let rereadAfterMultiDisconnect = false
  hostCall.mockImplementation(async ({ method }: HostCall) => {
    if (method === 'settings.get') {
      return { ok: true, result: { settings: { hostSettingWrites: ['linear', 'jira'] } } }
    }
    if (method === 'jira.disconnect') {
      rereadAfterMultiDisconnect = true
      return { ok: true, result: { ok: true } }
    }
    return {
      ok: true,
      result: rereadAfterMultiDisconnect
        ? { ...connected, sites: [site2], credentialProtection: null }
        : twoSitesPlaintext
    }
  })
  act(() => card.result.current.recheck())
  await flush()
  expect(card.result.current.status.credentialProtection).toBe('plaintext')
  await act(async () => {
    await card.result.current.disconnect('site-1')
  })
  expect(card.result.current.status.sites).toEqual([site2])
  expect(card.result.current.status.credentialProtection).toBeNull()
})
