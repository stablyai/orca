import { getMainHttpClient, type MainHttpClient, type MainHttpFetchInit } from './http-client'

/**
 * A fetch for main-process calls that must reach the network the way the app does: on the desktop
 * it goes through the Chromium session, so Orca's proxy setting and the OS proxy (PAC included)
 * apply; headless hosts use Node's fetch and the proxy environment. Session cookies are never sent,
 * and no-store keeps responses out of Chromium's HTTP cache, as Node fetch never cached.
 */
export function mainSessionFetch(
  input: string | URL | Request,
  init?: MainHttpFetchInit
): Promise<Response> {
  if (input instanceof Request) {
    return Promise.reject(new TypeError('mainSessionFetch takes a URL, not a Request'))
  }
  return getMainHttpClient().fetch(String(input), {
    ...init,
    credentials: 'omit',
    cache: 'no-store'
  })
}

let backendCloudFetch: MainHttpClient['fetch'] | undefined

export function setBackendCloudFetch(fetcher: MainHttpClient['fetch']): void {
  backendCloudFetch = fetcher
}

/** Only the Electron desktop core installs a transport for Cloud and signed package transfers. */
export const cloudSessionFetch: typeof mainSessionFetch = (input, init) => {
  if (!backendCloudFetch || input instanceof Request) {
    return mainSessionFetch(input, init)
  }
  return backendCloudFetch(String(input), init)
}
