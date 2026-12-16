import type { Session } from 'electron'
import { expect, it, vi } from 'vitest'
import { cdpCookieScopeKey } from '../browser-cookie-clear-store'
import type * as ClearStore from '../browser-cookie-clear-store'
import type { CookieClearIdentity } from '../storage/cookie-store-contracts'
import {
  createSessionCookieTracker,
  stopTrackingSessionCookies
} from './browser-session-cookie-tracker'
import {
  restoreLeftoverCookies,
  restoreUnpartitionedCookies
} from './browser-session-cookie-unpartitioned-restore'
import { fakeSession, sessionCookie } from './testing/fake-cookie-session.test-fixture'

vi.mock('electron', () => ({ session: {} }))
vi.mock('../../sessions/profiles/browser-session-registry', () => ({ browserSessionRegistry: {} }))
vi.mock('../browser-cookie-clear-store', async (importOriginal) => ({
  ...(await importOriginal<typeof ClearStore>()),
  openCookieClearStore: ({ cookies }: Session) => ({
    readAllCdpCookies: () => cookies.get({}),
    writeCookieIdentity: ({ url, name, value }: CookieClearIdentity) =>
      cookies.set({ url, name, value }),
    dispose: () => {}
  })
}))

it.each(['slot wait', 'merge'])(
  'keeps a sign-out during the CDP %s through a partial retry',
  async (phase) => {
    const rejected = new Set(['other'])
    const jar = fakeSession(rejected)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the cookie jar is used.
    const target = jar as unknown as Session
    const tracker = createSessionCookieTracker(
      'route',
      target,
      () => false,
      () => {}
    )
    const saved = ['first', 'other', 'sid'].map((name) => sessionCookie(name, 'example.com'))
    saved.push({
      ...sessionCookie('sid', 'example.com'),
      partitionKey: { topLevelSite: 'https://a.example', hasCrossSiteAncestor: true }
    })
    const set = jar.cookies.set
    const url = 'https://example.com/'
    const settle = () => new Promise<void>((resolve) => setImmediate(resolve))
    const signOut = async () => {
      await jar.cookies.remove(url, 'sid')
      await settle()
    }
    let native = true
    jar.cookies.set = async (cookie) => {
      if (phase === 'merge' && !native && cookie.name === 'other') {
        await signOut()
      }
      await set(cookie)
      if (cookie.name === 'first') {
        await set({ url, name: 'sid', value: 'fresh' })
        await settle()
      }
    }
    try {
      const { leftovers } = await restoreUnpartitionedCookies(target, saved)
      native = false
      if (phase === 'slot wait') {
        await signOut()
      }
      const missing = await restoreLeftoverCookies(target, leftovers, 'route')
      expect(missing.map((cookie) => cookie.name)).toEqual(['other'])
      expect(jar.names()).toEqual(['first'])
      jar.cookies.set = set
      rejected.clear()
      await restoreUnpartitionedCookies(target, missing)
      expect(jar.names()).toEqual(['first', 'other'])
    } finally {
      stopTrackingSessionCookies(tracker.filePath)
    }
  }
)

it('retries the unpartitioned login when a persistent twin arrives during the CDP wait', async () => {
  const rejected = new Set(['sid'])
  const jar = fakeSession(rejected)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the cookie jar is used.
  const target = jar as unknown as Session
  const tracker = createSessionCookieTracker(
    'route',
    target,
    () => false,
    () => {}
  )
  const saved = sessionCookie('sid', 'example.com')
  const key = cdpCookieScopeKey(saved)!
  const live = {
    name: 'sid',
    domain: 'example.com',
    path: '/',
    value: 'persistent',
    session: false,
    secure: true,
    httpOnly: false,
    sameSite: 'unspecified' as const
  }
  const twin = {
    ...live,
    partitionKey: { topLevelSite: 'https://a.example', hasCrossSiteAncestor: true }
  }
  tracker.saved.set(key, [saved])
  const restore = Promise.withResolvers<void>()
  tracker.restored = restore.promise
  try {
    const { leftovers } = await restoreUnpartitionedCookies(target, [saved])
    const get = jar.cookies.get
    jar.cookies.get = async () => [...(await get()), twin]
    jar.emitChanged(live, 'inserted', false)
    await new Promise<void>((resolve) => setImmediate(resolve))
    const missing = await restoreLeftoverCookies(target, leftovers, 'route')
    expect(missing).toEqual([saved])
    tracker.unrestored.set(key, missing)
    restore.resolve()
    await restore.promise
    rejected.clear()
    const retry = await restoreUnpartitionedCookies(target, missing)
    expect(await restoreLeftoverCookies(target, retry.leftovers, 'route')).toEqual([])
    expect((await get()).map((cookie) => cookie.value)).toEqual(['sid-value'])
  } finally {
    stopTrackingSessionCookies(tracker.filePath)
  }
})
