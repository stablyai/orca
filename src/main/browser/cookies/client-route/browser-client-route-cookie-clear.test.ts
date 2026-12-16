import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { pairedBrowserRouteIdentity } from '../../client-hosts/lifecycle/paired-runtime-browser-route-identity'
import {
  forgetClientHostRouteIdentity,
  registerPairedRuntimeBrowserClientHostPageQuery,
  setClientHostRouteIdentity
} from '../../client-hosts/lifecycle/paired-runtime-browser-client-host-state'
import {
  configureBrowserRoutePartitionBindingsForOrcaProfile,
  currentBrowserRoutePartitionBindingStore
} from '../../routing/partitions/browser-route-partition-binding-runtime'
import {
  clearGoogleCookiesForLocalTarget,
  googleCookieClearLocalTarget
} from '../browser-google-cookie-clear-target'
import {
  clientCookieTargetKey,
  clientHostCookieTargetKey,
  recordCookieImport,
  readCookieTargetEpoch
} from '../refresh/browser-cookie-import-record'
import {
  browserCookieRefreshSource,
  refreshBrowserCookies
} from '../refresh/browser-cookie-refresh-targets'
import { registerBrowserClientPageCookieJars } from '../../client-pages/lifecycle/browser-client-page-cookie-jars'
import { replaceRouteCookieNotice } from './browser-route-cookie-notices'
import { clearClientRouteProfileCookies } from './browser-client-route-cookie-clear'
import {
  bindRoutePartition,
  boundRoutePartition,
  importCookieFileIntoClientRoutePartition,
  importCookiesIntoClientRoutePartition
} from './browser-client-route-cookie-import'
import {
  clientRouteCookieImportSources,
  forgetClientRouteCookieImportSource,
  recordClientRouteCookieImportSource
} from './client-route-cookie-import-source-store'

let directory: string
const server = {
  id: 'server',
  name: 'Server',
  createdAt: 1,
  updatedAt: 2,
  lastUsedAt: null,
  runtimeId: 'runtime',
  pairingRevision: 2,
  preferredEndpointId: 'endpoint',
  endpoints: [
    {
      id: 'endpoint',
      kind: 'websocket' as const,
      label: 'WebSocket',
      endpoint: 'ws://localhost:1234',
      deviceToken: 'device',
      publicKeyB64: Buffer.alloc(32).toString('base64')
    }
  ]
}
const profile = { id: 'only-on-server', label: 'Work', scope: 'isolated' }
vi.mock('electron', () => ({ app: { getPath: () => directory } }))
vi.mock('../../sessions/profiles/browser-session-registry', () => ({ browserSessionRegistry: {} }))
vi.mock('../../../../shared/remote-runtime/host-store/runtime-environment-store', () => ({
  resolveEnvironment: async () => server
}))

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'orca-paired-clear-'))
  configureBrowserRoutePartitionBindingsForOrcaProfile({
    orcaProfileId: 'local',
    profileDirectory: directory
  })
})
afterEach(() => {
  forgetClientHostRouteIdentity(server.id)
  rmSync(directory, { recursive: true, force: true })
})

it('does not invalidate the replacement pairing and can rule out an offline desktop jar', async () => {
  const key = clientCookieTargetKey(server.id, profile.id)
  const before = readCookieTargetEpoch(key)
  const { routeIdentity } = pairedBrowserRouteIdentity('local', server, 'runtime')
  setClientHostRouteIdentity(server.id, routeIdentity)
  expect(await clearClientRouteProfileCookies(server.id, profile.id, 1)).toBe(false)
  forgetClientHostRouteIdentity(server.id)
  expect(readCookieTargetEpoch(key)).toBe(before)
  expect(await clearClientRouteProfileCookies(server.id, profile.id, 2)).toBe('not-applicable')
  expect(readCookieTargetEpoch(key)).toBe(before + 1)
  expect(currentBrowserRoutePartitionBindingStore().listBindings().size).toBe(0)
})

it('clearing an unbound server profile cancels a pending picker without creating a jar', async () => {
  const { routeIdentity } = pairedBrowserRouteIdentity('local', server, 'runtime')
  setClientHostRouteIdentity(server.id, routeIdentity)
  const file = Promise.withResolvers<string>()
  const picking = importCookieFileIntoClientRoutePartition(
    {
      environmentId: server.id,
      pairingRevision: 2,
      browserProfileId: profile.id,
      profile
    },
    () => file.promise
  )
  const target = (await googleCookieClearLocalTarget(profile.id, server.id, 2))!
  expect(await clearGoogleCookiesForLocalTarget(target)).toBe('empty')
  file.resolve('ignored.json')
  expect(await picking).toMatchObject({ ok: false, reason: 'Import was canceled.' })
  expect(currentBrowserRoutePartitionBindingStore().listBindings().size).toBe(0)
  forgetClientHostRouteIdentity(server.id)
  setClientHostRouteIdentity(server.id, routeIdentity)
  await expect(clearGoogleCookiesForLocalTarget(target)).rejects.toThrow('connection changed')
})

it('rejects a stale pairing before lookup, import, server fallback or clearing a previously issued receipt', async () => {
  const stale = {
    environmentId: server.id,
    browserProfileId: profile.id,
    profile,
    pairingRevision: 1
  }
  const browser = { ...stale, browserFamily: 'chrome' }
  const rejected = { ok: false, reasonCode: 'serverRepaired' }
  expect(await importCookiesIntoClientRoutePartition(browser)).toMatchObject(rejected)
  expect(await importCookiesIntoClientRoutePartition({ ...browser, pairingRevision: 2 })).toBeNull()

  setClientHostRouteIdentity(
    server.id,
    pairedBrowserRouteIdentity('local', server, 'runtime').routeIdentity
  )
  await expect(googleCookieClearLocalTarget(profile.id, server.id, 1)).rejects.toThrow(
    'connection changed'
  )
  expect(await importCookiesIntoClientRoutePartition(browser)).toMatchObject(rejected)
  expect(await importCookieFileIntoClientRoutePartition(stale, async () => null)).toMatchObject(
    rejected
  )
  const receipt = (await googleCookieClearLocalTarget(profile.id, server.id, 2))!
  server.pairingRevision = 3
  try {
    await expect(clearGoogleCookiesForLocalTarget(receipt)).rejects.toThrow('connection changed')
    await expect(googleCookieClearLocalTarget(profile.id, server.id, 3)).rejects.toThrow(
      'connection changed'
    )
    expect(
      await importCookieFileIntoClientRoutePartition(
        { ...stale, pairingRevision: 2 },
        async () => null
      )
    ).toMatchObject(rejected)
    expect(currentBrowserRoutePartitionBindingStore().listBindings().size).toBe(0)
  } finally {
    server.pairingRevision = 2
  }
})

it('keeps a route import badge exclusive to its bound partition until retirement', async () => {
  const target = (pairingRevision: number) =>
    pairedBrowserRouteIdentity('local', { ...server, pairingRevision }, 'runtime').routeIdentity
  const first = target(2)
  const second = target(3)
  const partition = bindRoutePartition(first, profile.id, profile)
  const replacement = bindRoutePartition(second, profile.id, profile)
  const sources = (identity: typeof first) =>
    clientRouteCookieImportSources(server.id, (profileId, bindings) =>
      boundRoutePartition(identity, profileId, bindings)
    )
  const source = { browserFamily: 'manual' as const, importedAt: 123 }
  const record = (jar: string) =>
    recordClientRouteCookieImportSource({
      route: server.id,
      profileId: profile.id,
      partition: jar,
      source
    })
  await record(partition)
  expect(await sources(first)).toEqual({ 'only-on-server': source })
  expect(await sources(second)).toEqual({})
  await record(replacement)
  await forgetClientRouteCookieImportSource(partition)
  expect(await sources(second)).toEqual({ 'only-on-server': source })
  await forgetClientRouteCookieImportSource(replacement)
  expect(await sources(second)).toEqual({})
})

it('rejects a stale refresh even when the new pairing has its own record or permits server fallback', async () => {
  const { routeIdentity } = pairedBrowserRouteIdentity('local', server, 'runtime')
  setClientHostRouteIdentity(server.id, routeIdentity)
  const partition = bindRoutePartition(routeIdentity, profile.id, profile)
  await recordCookieImport(partition, {
    source: { browserFamily: 'missing-browser', profileDirectory: 'Default', profileName: 'Work' },
    full: true,
    at: 123,
    sites: { 'example.com': { importedAt: 123, cookies: [] } }
  })
  const old = { environmentId: server.id, profileId: profile.id, profile, pairingRevision: 1 }
  const current = { ...old, pairingRevision: 2 }
  const displayed = (await browserCookieRefreshSource(current))!
  expect(displayed.profileName).toBe('Work')
  expect(await browserCookieRefreshSource(old)).toBeNull()
  const refresh = () => refreshBrowserCookies(old, displayed, async () => false)
  expect(await refresh()).toMatchObject({ ok: false, reasonCode: 'serverRepaired' })
  await recordCookieImport(partition, {
    source: { browserFamily: 'missing-browser', profileDirectory: 'Other', profileName: 'Work' },
    full: true,
    at: 123,
    sites: { 'other.org': { importedAt: 123, cookies: [] } }
  })
  expect(await refreshBrowserCookies(current, displayed, async () => false)).toMatchObject({
    reasonCode: 'noRefreshSource'
  })
  forgetClientHostRouteIdentity(server.id)
  expect(await refresh()).toMatchObject({ ok: false, reasonCode: 'serverRepaired' })
  expect(await browserCookieRefreshSource(current)).toBeUndefined()
})

it('authorizes a teammate import only for a live page and cancels a picker when its lease ends', async () => {
  const environmentId = 'teammate-view:person:home:bot:account'
  const target = {
    environmentId,
    browserPageId: 'page',
    browserProfileId: profile.id,
    pairingRevision: null
  }
  const { routeIdentity } = pairedBrowserRouteIdentity(
    'local',
    { ...server, id: environmentId },
    'runtime'
  )
  setClientHostRouteIdentity(environmentId, routeIdentity)
  let live = true
  registerPairedRuntimeBrowserClientHostPageQuery(
    (host, page) => live && host === environmentId && page === 'page'
  )
  const release = registerBrowserClientPageCookieJars(environmentId, () => ({
    partition: 'persist:teammate',
    browserProfileId: profile.id
  }))
  const fromBrowser = () =>
    importCookiesIntoClientRoutePartition({
      ...target,
      browserFamily: 'missing-browser'
    })
  try {
    expect(await fromBrowser()).toMatchObject({ reasonCode: 'browserNotFound' })
    expect(await importCookieFileIntoClientRoutePartition(target, async () => null)).toMatchObject({
      ok: false,
      reason: 'canceled'
    })
    const result = await importCookieFileIntoClientRoutePartition(target, async () => {
      live = false
      return 'ignored.json'
    })
    expect(result).toMatchObject({ ok: false, reason: 'Import was canceled.' })
    expect(await fromBrowser()).toMatchObject({ ok: false })
    forgetClientHostRouteIdentity(environmentId)
    expect(await fromBrowser()).toMatchObject({ ok: false })
    expect(currentBrowserRoutePartitionBindingStore().listBindings().size).toBe(0)
  } finally {
    release()
    forgetClientHostRouteIdentity(environmentId)
    registerPairedRuntimeBrowserClientHostPageQuery(() => false)
  }
})

it('revokes only the disconnected host’s existing recovery notices', () => {
  const { routeIdentity } = pairedBrowserRouteIdentity('local', server, 'runtime')
  setClientHostRouteIdentity(server.id, routeIdentity)
  const notice = (host: string) =>
    replaceRouteCookieNotice(host, 1, () => {}, clientHostCookieTargetKey(host))
  const previous = notice(server.id)
  const other = notice('other')
  forgetClientHostRouteIdentity(server.id)
  expect(notice(server.id)).not.toBe(previous)
  expect(notice('other')).toBe(other)
})

it('rejects a page profile switch before import or during the file picker even if the partition is reused', async () => {
  const { routeIdentity } = pairedBrowserRouteIdentity('local', server, 'runtime')
  setClientHostRouteIdentity(server.id, routeIdentity)
  const target = {
    environmentId: server.id,
    pairingRevision: 2,
    browserPageId: 'page',
    browserProfileId: profile.id
  }
  let browserProfileId = 'other'
  const release = registerBrowserClientPageCookieJars(server.id, () => ({
    partition: 'persist:shared',
    browserProfileId
  }))
  try {
    expect(
      await importCookiesIntoClientRoutePartition({
        ...target,
        browserFamily: 'missing-browser'
      })
    ).toMatchObject({ reasonCode: 'pageChanged' })
    browserProfileId = profile.id
    const result = await importCookieFileIntoClientRoutePartition(target, async () => {
      browserProfileId = 'other'
      return 'ignored.json'
    })
    expect(result).toMatchObject({ reasonCode: 'pageChanged' })
  } finally {
    release()
  }
})
