import { expect, it, vi } from 'vitest'

vi.mock('../api-runtime/browser-extension-api-host', () => ({}))
vi.mock('../tabs-and-windows/browser-extension-tab-model', () => ({}))
vi.mock('../permissions/browser-extension-session-permissions', () => ({
  browserExtensionHostPatternsInSession: () => ['<all_urls>']
}))

import {
  getBrowserExtensionNamespace,
  type BrowserExtensionCaller
} from '../api-runtime/browser-extension-namespace-registry'
import { registerCookiesNamespace } from './cookies'

it('returns the canonical URL from cookies.remove, as Chrome does', async () => {
  const removeCookie = vi.fn(async () => {})
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: remove reads only the session's cookies and the extension, which the mocked permissions ignore.
  const caller = {
    session: { cookies: { remove: removeCookie } },
    extension: { id: 'a'.repeat(32) }
  } as unknown as BrowserExtensionCaller
  registerCookiesNamespace()
  const remove = getBrowserExtensionNamespace('cookies')?.methods.remove

  await expect(
    remove?.invoke(caller, [{ url: 'https://Example.com', name: 'sid' }])
  ).resolves.toEqual({
    url: 'https://example.com/',
    name: 'sid',
    storeId: '0'
  })
  expect(removeCookie).toHaveBeenCalledWith('https://Example.com', 'sid')
})
