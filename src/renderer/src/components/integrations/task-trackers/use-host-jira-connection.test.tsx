// @vitest-environment happy-dom

import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { JiraConnectionStatus, JiraSite } from '../../../../../shared/jira/jira-types'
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
  ensureRuntimeEnvironmentCompatible: (...a: unknown[]) => compatible(...a)
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-environment-call', () => ({
  callRuntimeEnvironmentWithRevision: (c: HostCall) => hostCall(c)
}))
vi.mock('@/runtime/jira/runtime-jira-image-cache', () => ({
  clearJiraImageCache: (...a: unknown[]) => clearImageCache(...a)
}))

const setHost = (id: string, transport: 'ready' | 'disconnected' = 'ready') => {
  const status = {
    runtimeId: `rt-${id}`,
    rendererGraphEpoch: 1,
    graphStatus: 'ready' as const,
    authoritativeWindowId: null,
    liveTabCount: 0,
    liveLeafCount: 0
  }
  useAppStore.getState().setRuntimeEnvironmentStatus(id, {
    status,
    checkedAt: 1,
    snapshot: {
      environmentId: id,
      pairingRevision: 1,
      sequence: 1,
      checkedAt: 1,
      status,
      verification: 'verified',
      transport
    }
  })
}

const viewer = { accountId: 'a1', displayName: 'Host User', email: 'j@e.co' }
const site: JiraSite = {
  id: 's1',
  siteUrl: 'https://h.atlassian.net',
  email: 'j@e.co',
  displayName: 'Host User',
  accountId: 'a1',
  authType: 'cloud'
}
const site2: JiraSite = { ...site, id: 's2', displayName: 'Site 2' }
const connected: JiraConnectionStatus = { connected: true, viewer, sites: [site] }
const disconnected: JiraConnectionStatus = { connected: false, viewer: null }
const connectArgs = { ...site, apiToken: 'tok' }
const writes: Record<string, string[]> = { 'host-a': ['linear', 'jira'], 'host-old': ['linear'] }
const pin7 = { expectedEnvironmentPairingRevision: 7 }

const ok = (result: unknown) => ({ ok: true, result })
const sent = (id: string, m: string) =>
  hostCall.mock.calls.filter(([c]) => c.environmentId === id && c.method === m).length
const pinOf = (m: string) =>
  hostCall.mock.calls.find(([c]) => c.environmentId === 'host-a' && c.method === m)?.[0]
    .expectedEnvironmentPairingRevision
const flush = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))))
const run = (fn: () => Promise<unknown>) => act(async () => void (await fn()))
const defer = () => {
  let resolve!: (v: unknown) => void
  return { promise: new Promise((r) => (resolve = r)), resolve }
}
const repairA = () =>
  replaceRuntimeEnvironmentRevisions([{ id: 'host-a', createdAt: 1, pairingRevision: 8 }], {
    retired: ['host-a'],
    sameHost: []
  })

const mockHost = (fn?: (c: HostCall) => unknown) =>
  hostCall.mockImplementation(async (c: HostCall) => {
    const custom = fn?.(c)
    if (custom !== undefined) {
      return custom
    }
    const defaults: Record<string, unknown> = {
      'settings.get': { settings: { hostSettingWrites: writes[c.environmentId] } },
      'jira.status': connected,
      'jira.disconnect': { ok: true }
    }
    return ok(defaults[c.method] ?? { ok: true, viewer })
  })

const renderCard = async (environmentId = 'host-a') => {
  const card = renderHook(() =>
    useHostJiraConnection({ target: { kind: 'environment', environmentId }, available: true })
  )
  await flush()
  return () => card.result.current
}

beforeEach(() => {
  compatible.mockReset().mockResolvedValue(null)
  clearImageCache.mockReset()
  hostCall.mockReset()
  mockHost()
  clearRuntimeEnvironmentConnectionGenerations()
  useAppStore.getState().retainRuntimeEnvironmentStatuses([])
  ;['host-a', 'host-old'].forEach((h) => setHost(h))
  replaceRuntimeEnvironmentRevisions([
    { id: 'host-a', createdAt: 1, pairingRevision: 7 },
    { id: 'host-old', createdAt: 1, pairingRevision: 3 }
  ])
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

it('routes Jira actions with pairing pin, re-reads once on connect, blocks older hosts, and hides status when unreachable', async () => {
  const connectJira = vi.fn()
  useAppStore.setState({ connectJira, jiraStatus: connected, jiraStatusChecked: true })
  let st: JiraConnectionStatus = disconnected
  mockHost(({ method }) =>
    method === 'jira.status'
      ? ok(st)
      : method === 'jira.connect'
        ? ((st = { ...connected, credentialProtection: 'plaintext' }), ok({ ok: true, viewer }))
        : undefined
  )
  const cur = await renderCard('host-a')
  await run(async () => expect(await cur().connect(connectArgs)).toEqual({ ok: true, viewer }))
  expect(cur().status).toMatchObject({ sites: [site], credentialProtection: 'plaintext' })
  // Contact loss while connected hides credentialProtection and sites without leaking store jiraStatus.
  act(() => setHost('host-a', 'disconnected'))
  await flush()
  expect(cur().unreachableNote).toContain("Couldn't read Jira access")
  expect(cur().status).toEqual(disconnected)
  act(() => setHost('host-a', 'ready'))
  await flush()

  await run(async () => expect(await cur().test('s1')).toEqual({ ok: true, viewer }))
  hostCall.mockImplementationOnce(async () => ({
    ok: false,
    error: { code: 'failed', message: 'x' }
  }))
  await run(() => expect(cur().disconnect('s1')).rejects.toThrow())
  expect(clearImageCache).not.toHaveBeenCalled()
  await run(() => cur().disconnect('s1'))
  expect(clearImageCache).toHaveBeenCalledWith('host-a')
  expect(cur().status).toMatchObject({ connected: false, sites: [] })
  expect(sent('host-a', 'jira.status')).toBe(2)
  expect(['jira.connect', 'jira.testConnection', 'jira.disconnect'].map(pinOf)).toEqual([7, 7, 7])
  expect(connectJira).not.toHaveBeenCalled()

  const old = await renderCard('host-old')
  expect(old().status.sites).toEqual([site])
  expect(old().writeBlockedNote).toContain('Update Orca on')
  await run(async () => expect((await old().connect(connectArgs)).ok).toBe(false))
  expect(sent('host-old', 'jira.connect')).toBe(0)
})

it('fences re-pairs, post-connect refresh across Test/Disconnect, and multi-site plaintext disconnect', async () => {
  const cur = await renderCard('host-a')
  const [firstKey, staleDisconnect] = [cur().hostKey, cur().disconnect]
  mockHost(({ method }) =>
    method === 'settings.get'
      ? ok({ settings: { hostSettingWrites: ['linear'] } })
      : method === 'jira.status'
        ? ok(disconnected)
        : undefined
  )
  act(repairA)
  await flush()
  expect(cur().hostKey).not.toBe(firstKey)
  expect(cur().writeBlockedNote).not.toBeNull()
  await run(() => staleDisconnect('s1'))
  expect(pinOf('jira.disconnect')).toBe(7)

  const twoPlain = {
    ...connected,
    sites: [site, site2],
    credentialProtection: 'plaintext' as const
  }
  const [r1, r2] = [defer(), defer()]
  const q: unknown[] = [
    ok(connected),
    r1.promise,
    r2.promise,
    ok(twoPlain),
    ok({ ...connected, sites: [site2], credentialProtection: null })
  ]
  mockHost(({ method }) => (method === 'jira.status' ? q.shift() : undefined))

  const cur2 = await renderCard('host-a')
  let settled = false
  let pending: Promise<unknown> = Promise.resolve()
  const onDone = () => (settled = true)
  act(() => void (pending = cur2().connect(connectArgs).then(onDone)))
  await flush()
  expect(settled).toBe(false)
  await run(() => cur2().test('s1'))
  r1.resolve(ok({ ...connected, sites: [site, site2] }))
  await run(() => pending)
  expect(cur2().status.sites).toEqual([site, site2])

  act(() => void (pending = cur2().connect(connectArgs)))
  await flush()
  await run(() => cur2().disconnect('s1'))
  r2.resolve(ok(twoPlain))
  await run(() => pending)
  expect(cur2().status.sites).toEqual([site2])

  act(() => cur2().recheck())
  await flush()
  expect(cur2().status).toMatchObject({ sites: [site, site2], credentialProtection: 'plaintext' })
  await run(() => cur2().disconnect('s1'))
  expect(cur2().status).toMatchObject({ sites: [site2], credentialProtection: null })
})

it('invalidates same-revision in-flight status on disconnect and fences retired-pairing replies from rev-8 status/cache', async () => {
  const [pre, rev8, lateDisc] = [defer(), defer(), defer()]
  const sQ: unknown[] = [pre.promise, ok(disconnected), rev8.promise]
  const dQ: unknown[] = [ok({ ok: true }), lateDisc.promise]
  mockHost(({ method }) =>
    method === 'jira.status' ? sQ.shift() : method === 'jira.disconnect' ? dQ.shift() : undefined
  )
  const target = { kind: 'environment', environmentId: 'host-a' } as const
  const oldRead = jiraStatusForTarget(target)
  await jiraDisconnectForTarget(target, 's1', pin7)
  expect((await jiraStatusForTarget(target)).connected).toBe(false)

  clearImageCache.mockClear()
  const pendingLate = jiraDisconnectForTarget(target, 's1', pin7)
  await flush()
  repairA()
  const rev8Read1 = jiraStatusForTarget(target)
  await flush()
  lateDisc.resolve(ok({ ok: true }))
  await pendingLate
  expect(clearImageCache).not.toHaveBeenCalled()
  const rev8Read2 = jiraStatusForTarget(target)
  await flush()
  expect(sent('host-a', 'jira.status')).toBe(3)
  ;[pre, rev8].forEach((d) => d.resolve(ok(connected)))
  await Promise.all([oldRead, rev8Read1, rev8Read2])
})
