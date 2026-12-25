import { afterEach, describe, expect, it, vi } from 'vitest'

const tabs = new Map<number, ReturnType<typeof makeTab>>()
vi.mock('electron', () => ({ webContents: { fromId: (id: number) => tabs.get(id) } }))

import {
  getBrowserExtensionActiveTabScriptGrant,
  grantBrowserExtensionActiveTab,
  revokeBrowserExtensionActiveTab
} from './browser-extension-active-tab'
import { canExtensionAccessRequest } from './browser-extension-request-host-access'

const EXT_ID = 'a'.repeat(32)
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double supplies only the Electron members read by activeTab.
const SESSION = {} as Electron.Session
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double supplies only the Electron members read by activeTab.
const EXTENSION = {
  id: EXT_ID,
  manifest: { permissions: ['activeTab', 'scripting'] }
} as Electron.Extension

const makeTab = (id: number, url: string) => {
  const tab = {
    id,
    session: SESSION,
    mainFrame: { isDestroyed: () => false },
    isDestroyed: () => false,
    getURL: () => url
  }
  tabs.set(id, tab)
  return tab
}

const ask = (tabId: number, url: string, initiator: string | null) =>
  canExtensionAccessRequest(EXT_ID, { url, initiator, tabId, type: 'xmlhttprequest' }, () => false)

describe('activeTab request host-access boundary on blob pages', () => {
  afterEach(() => {
    tabs.forEach((_, id) => revokeBrowserExtensionActiveTab(id))
    tabs.clear()
  })

  it('matches embedded http(s) origin for requests while keeping scripting and restricted origins blocked', () => {
    makeTab(201, 'blob:https://example.com/550e8400-e29b-41d4-a716-446655440000')
    grantBrowserExtensionActiveTab(EXTENSION, 201)

    expect(ask(201, 'https://example.com/api', 'https://example.com')).toBe(true)
    expect(getBrowserExtensionActiveTabScriptGrant(EXTENSION, SESSION, 201)).toBeNull()
    expect(ask(201, 'https://other.com/api', 'https://example.com')).toBe(false)

    for (const [id, tabUrl, requestUrl, initiator] of [
      [202, 'blob:null/550e8400-e29b-41d4-a716-446655440000', 'https://example.com/api', 'null'],
      [
        203,
        'blob:https://chromewebstore.google.com/550e8400-e29b-41d4-a716-446655440000',
        'https://chromewebstore.google.com/api',
        'https://chromewebstore.google.com'
      ],
      [
        204,
        'blob:https://chrome.google.com/550e8400-e29b-41d4-a716-446655440000',
        'https://chrome.google.com/webstore/api',
        'https://chrome.google.com'
      ]
    ] as const) {
      makeTab(id, tabUrl)
      grantBrowserExtensionActiveTab(EXTENSION, id)
      expect(ask(id, requestUrl, initiator)).toBe(false)
    }
  })
})
