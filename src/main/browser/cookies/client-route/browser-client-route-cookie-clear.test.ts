import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { pairedBrowserRouteIdentity } from '../../client-hosts/lifecycle/paired-runtime-browser-route-identity'
import {
  forgetClientHostRouteIdentity,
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
  readCookieTargetEpoch
} from '../refresh/browser-cookie-import-record'
import { clearClientRouteProfileCookies } from './browser-client-route-cookie-clear'
import { importCookieFileIntoClientRoutePartition } from './browser-client-route-cookie-import'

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
  expect(await clearClientRouteProfileCookies(server.id, profile.id, 2)).toBe(true)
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
      browserProfileId: profile.id,
      profile
    },
    () => file.promise
  )
  const target = googleCookieClearLocalTarget(profile.id, server.id)!
  expect(await clearGoogleCookiesForLocalTarget(target)).toBe('empty')
  file.resolve('ignored.json')
  expect(await picking).toMatchObject({ ok: false, reason: 'Import was canceled.' })
  expect(currentBrowserRoutePartitionBindingStore().listBindings().size).toBe(0)
  forgetClientHostRouteIdentity(server.id)
  setClientHostRouteIdentity(server.id, routeIdentity)
  await expect(clearGoogleCookiesForLocalTarget(target)).rejects.toThrow('connection changed')
})
