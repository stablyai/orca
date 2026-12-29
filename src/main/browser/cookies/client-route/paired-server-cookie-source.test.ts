import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { CdpCookie } from '../browser-cdp-cookie'
import { createChromiumCookieTestDatabase } from '../browser-cookie-import-test-database'
import type { CdpCookieSlot, CookieClearIdentity } from '../storage/cookie-store-contracts'

const state = vi.hoisted(() => {
  const written: CookieClearIdentity[] = []
  const jar: CdpCookie[] = []
  const deleted: CdpCookieSlot[] = []
  const wire: string[] = []
  return { written, jar, deleted, wire, cookiesPath: '' }
})

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() }, session: {} }))
vi.mock('../browser-cookie-import-diagnostics', () => ({ diag: vi.fn() }))
vi.mock('../../sessions/profiles/browser-session-registry', () => ({ browserSessionRegistry: {} }))
vi.mock('../sources/browser-cookie-key', () => ({
  getEncryptionKey: async () => ({ mode: 'aes-128-cbc', keysByVersion: {} })
}))
vi.mock('../sources/resolve-cookie-import-browser', () => ({
  resolveCookieImportBrowser: async () => ({
    family: 'chrome',
    label: 'Google Chrome',
    cookiesPath: state.cookiesPath,
    profiles: [{ name: 'Person 1', directory: 'Default' }],
    selectedProfile: 'Default'
  })
}))
vi.mock('../storage/browser-cookie-session-target', () => ({
  cookieImportTarget: (partition: string) => ({
    partition,
    mutationLockOwner: state,
    openWriteStore: () => ({
      writeCookieIdentity: async (identity: CookieClearIdentity) => {
        state.written.push(identity)
        state.jar.push({
          name: identity.name,
          value: identity.value,
          domain: identity.hostOnly ? identity.domain?.replace(/^\./, '') : identity.domain,
          path: identity.path ?? '/',
          ...(identity.partitionKey ? { partitionKey: identity.partitionKey } : {})
        })
      },
      readAllCdpCookies: async () => state.jar,
      deleteCdpCookie: async (slot: CdpCookieSlot) => void state.deleted.push(slot),
      dispose: () => {}
    })
  })
}))
// The server end of the call, answering through the JSON the link carries.
vi.mock(
  '../../../runtime/environments/requests/runtime-environment-transport-routing',
  async () => {
    const { readSourceBrowserCookies } = await import('../sources/read-source-browser-cookies')
    return {
      callRuntimeEnvironment: async (
        _root: string,
        _environmentId: string,
        _method: string,
        params: Parameters<typeof readSourceBrowserCookies>[0]
      ) => {
        const reply = JSON.stringify(await readSourceBrowserCookies(params))
        state.wire.push(reply)
        return { id: '1', ok: true, result: JSON.parse(reply) }
      }
    }
  }
)
vi.mock('../../../runtime/environments/catalog/runtime-environment-registry-root', () => ({
  getRuntimeEnvironmentRegistryRoot: () => tmpdir(),
  readRegisteredPairingRevision: async () => 1
}))

import { pairedServerCookieImportSource } from './paired-server-cookie-source'

let directory: string

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'orca-server-cookies-'))
  state.cookiesPath = join(directory, 'Cookies')
  for (const list of [state.written, state.jar, state.deleted, state.wire]) {
    list.length = 0
  }
})

afterEach(() => rmSync(directory, { recursive: true, force: true }))

it("writes a server's logins at the slots its browser kept them in, and only the chosen sites'", async () => {
  const partition = { topFrameSiteKey: 'https://shop.example', hasCrossSiteAncestor: 1 } as const
  createChromiumCookieTestDatabase(state.cookiesPath, [
    { name: 'session', value: 'host-only', domain: 'app.example.com', isHttpOnly: 1, sameSite: 1 },
    { name: 'sso', value: 'every subdomain', isSecure: 1, sameSite: 0 },
    { name: 'embed', value: 'in a frame', isSecure: 1, sameSite: 0, ...partition },
    { name: 'other', value: 'not chosen', domain: '.elsewhere.test' },
    { name: 'SIDCC', value: 'bound to that computer', domain: '.google.com' }
  ]).close()

  const source = await pairedServerCookieImportSource({
    environmentId: 'server',
    browserFamily: 'chrome',
    sites: ['example.com', 'google.com']
  })
  if ('reason' in source) {
    throw new Error(source.reason)
  }
  const result = await source.importInto('persist:route', { saveSessionCookies: false })

  expect(state.written).toMatchObject([
    {
      name: 'session',
      value: 'host-only',
      domain: 'app.example.com',
      hostOnly: true,
      httpOnly: true,
      secure: false,
      sameSite: 'lax'
    },
    {
      name: 'sso',
      value: 'every subdomain',
      domain: '.example.com',
      hostOnly: false,
      secure: true,
      sameSite: 'no_restriction'
    },
    {
      name: 'embed',
      value: 'in a frame',
      partitionKey: { topLevelSite: 'https://shop.example', hasCrossSiteAncestor: true }
    }
  ])
  expect(result).toMatchObject({
    ok: true,
    summary: { totalCookies: 4, importedCookies: 3, skippedCookies: 1 }
  })
  expect(source.badge).toEqual({
    browserFamily: 'chrome',
    profileName: 'Person 1',
    fromServer: true
  })
  expect(state.wire.join()).not.toMatch(/not chosen|bound to that computer/)
})

it("keeps this desktop's login where the server couldn't decrypt its own", async () => {
  createChromiumCookieTestDatabase(state.cookiesPath, [
    { name: 'sid', value: 'readable', domain: '.example.com' },
    { name: 'sid', value: '', domain: 'www.example.com', encryptedValue: Buffer.from('v20sealed') }
  ]).close()
  state.jar.push(
    { name: 'sid', value: 'signed in here', domain: 'www.example.com', path: '/' },
    { name: 'sid', value: 'stale', domain: 'old.example.com', path: '/' }
  )

  const source = await pairedServerCookieImportSource({
    environmentId: 'server',
    browserFamily: 'chrome'
  })
  if ('reason' in source) {
    throw new Error(source.reason)
  }
  const result = await source.importInto('persist:route', { saveSessionCookies: false })

  expect(state.deleted).toEqual([{ name: 'sid', domain: 'old.example.com', path: '/' }])
  expect(result).toMatchObject({
    ok: true,
    summary: {
      importedCookies: 1,
      skippedCookies: 1,
      warning: { code: 'cookies-undecryptable', failedCookies: 1, reason: 'app-bound-encryption' }
    }
  })
})
