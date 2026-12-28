import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp', on: () => {} } }))

import {
  getBrowserExtensionNamespace,
  type BrowserExtensionCaller
} from '../api-runtime/browser-extension-namespace-registry'
import { registerCookiesNamespace } from './cookies'

function cookieMatchesUrl(cookie: Electron.Cookie, url: URL): boolean {
  if (cookie.secure && url.protocol !== 'https:') {
    return false
  }
  const host = url.hostname.toLowerCase()
  const domain = (cookie.domain ?? '').toLowerCase()
  const domainMatches = cookie.hostOnly
    ? host === domain
    : host === domain.replace(/^\./, '') ||
      host.endsWith(domain.startsWith('.') ? domain : `.${domain}`)
  if (!domainMatches) {
    return false
  }
  const cookiePath = cookie.path ?? '/'
  return (
    url.pathname === cookiePath ||
    (cookiePath.endsWith('/')
      ? url.pathname.startsWith(cookiePath)
      : url.pathname.startsWith(`${cookiePath}/`))
  )
}

function createCaller(
  initialCookies: Electron.Cookie[] = [],
  hostPermissions = ['https://*.example.com/*']
) {
  const jar = [...initialCookies]
  const removeSpy = vi.fn(async (url: string, name: string) => {
    const parsed = new URL(url)
    for (let i = jar.length - 1; i >= 0; i -= 1) {
      if (jar[i]!.name === name && cookieMatchesUrl(jar[i]!, parsed)) {
        jar.splice(i, 1)
      }
    }
  })
  const cookiesApi = {
    get: vi.fn(async (filter: Electron.CookiesGetFilter) => {
      const parsedUrl = filter.url ? new URL(filter.url) : null
      return jar.filter((cookie) => {
        if (filter.name !== undefined && cookie.name !== filter.name) {
          return false
        }
        if (filter.path !== undefined && (cookie.path ?? '/') !== filter.path) {
          return false
        }
        if (filter.domain !== undefined) {
          const wanted = filter.domain.replace(/^\./, '').toLowerCase()
          const actual = (cookie.domain ?? '').replace(/^\./, '').toLowerCase()
          if (actual !== wanted) {
            return false
          }
        }
        if (parsedUrl && !cookieMatchesUrl(cookie, parsedUrl)) {
          return false
        }
        return true
      })
    }),
    set: vi.fn(async (details: Electron.CookiesSetDetails) => {
      const parsed = new URL(details.url)
      const hostOnly = details.domain === undefined
      const domain = hostOnly
        ? parsed.hostname
        : details.domain!.startsWith('.')
          ? details.domain!
          : `.${details.domain!}`
      const path = details.path ?? (parsed.pathname || '/')
      const next: Electron.Cookie = {
        name: details.name ?? '',
        value: details.value ?? '',
        domain,
        hostOnly,
        path,
        secure: details.secure ?? false,
        httpOnly: details.httpOnly ?? false,
        session: details.expirationDate === undefined,
        ...(details.expirationDate !== undefined ? { expirationDate: details.expirationDate } : {}),
        sameSite: details.sameSite ?? 'unspecified'
      }
      const existingIndex = jar.findIndex(
        (c) => c.name === next.name && c.domain === next.domain && c.path === next.path
      )
      if (existingIndex !== -1) {
        jar[existingIndex] = next
      } else {
        jar.push(next)
      }
    }),
    remove: removeSpy
  }
  const caller = {
    browserProfileId: 'default',
    extension: {
      id: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      manifest: {
        manifest_version: 3,
        permissions: ['cookies'],
        host_permissions: hostPermissions
      },
      name: 'CookieTester',
      path: '/tmp',
      url: '',
      version: '1.0',
      dynamicId: ''
    },
    session: { cookies: cookiesApi }
  } as unknown as BrowserExtensionCaller

  registerCookiesNamespace()
  const ns = getBrowserExtensionNamespace('cookies')!
  return { caller, ns, removeSpy }
}

describe('chrome.cookies namespace', () => {
  it('returns null from cookies.remove when no matching cookie exists and canonical details when removed', async () => {
    const { caller, ns, removeSpy } = createCaller([
      {
        name: 'sid',
        value: 'abc',
        domain: 'app.example.com',
        hostOnly: true,
        path: '/',
        secure: true,
        httpOnly: false,
        session: true,
        sameSite: 'lax'
      }
    ])

    const missing = await ns.methods.remove.invoke(caller, [
      { url: 'https://app.example.com', name: 'nonexistent' }
    ])
    expect(missing).toBeNull()
    expect(removeSpy).not.toHaveBeenCalled()

    const removed = await ns.methods.remove.invoke(caller, [
      { url: 'https://app.example.com', name: 'sid' }
    ])
    expect(removed).toEqual({
      url: 'https://app.example.com/',
      name: 'sid',
      storeId: '0'
    })
    expect(removeSpy).toHaveBeenCalledTimes(1)
  })

  it('returns the exact cookie written by cookies.set when path or hostOnly differs from other cookies', async () => {
    const { caller, ns } = createCaller([
      {
        name: 'sid',
        value: 'sub-path',
        domain: 'app.example.com',
        hostOnly: true,
        path: '/app',
        secure: true,
        httpOnly: false,
        session: true,
        sameSite: 'lax'
      },
      {
        name: 'tok',
        value: 'parent-domain',
        domain: '.example.com',
        hostOnly: false,
        path: '/',
        secure: true,
        httpOnly: false,
        session: true,
        sameSite: 'lax'
      }
    ])

    // Explicit path outside url.pathname must still find the newly written cookie.
    const adminCookie = await ns.methods.set.invoke(caller, [
      { url: 'https://app.example.com/app', name: 'admin', value: '1', path: '/admin' }
    ])
    expect(adminCookie).toMatchObject({ name: 'admin', value: '1', path: '/admin' })

    // Explicit shorter path must return the '/' cookie, not the pre-existing '/app' cookie.
    const rootCookie = await ns.methods.set.invoke(caller, [
      { url: 'https://app.example.com/app', name: 'sid', value: 'root-path', path: '/' }
    ])
    expect(rootCookie).toMatchObject({ name: 'sid', value: 'root-path', path: '/' })

    // Omitting domain creates a host-only cookie; must not return the pre-existing '.example.com' cookie.
    const hostOnlyCookie = await ns.methods.set.invoke(caller, [
      { url: 'https://app.example.com/', name: 'tok', value: 'host-only' }
    ])
    expect(hostOnlyCookie).toMatchObject({
      name: 'tok',
      value: 'host-only',
      domain: 'app.example.com',
      hostOnly: true
    })
  })
})
