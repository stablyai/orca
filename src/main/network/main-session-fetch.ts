import { getMainHttpClient } from './http-client'

/**
 * A fetch for main-process calls that must reach the network the way the app does: on the desktop
 * it goes through the Chromium session, so Orca's proxy setting and the OS proxy (PAC included)
 * apply; headless hosts use Node's fetch and the proxy environment. Session cookies are never sent.
 */
export const mainSessionFetch: typeof globalThis.fetch = (input, init) => {
  if (input instanceof Request) {
    return Promise.reject(new TypeError('mainSessionFetch takes a URL, not a Request'))
  }
  return getMainHttpClient().fetch(String(input), { ...init, credentials: 'omit' })
}
