import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp' },
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: { handle: () => {}, removeHandler: () => {} },
  webContents: { fromId: () => undefined, getAllWebContents: () => [] }
}))

import { captureVisibleTabDenial } from './tabs-capture'

const EXT_ID = 'a'.repeat(32)
const OTHER_EXT_ID = 'b'.repeat(32)

describe('captureVisibleTabDenial security boundary', () => {
  it('denies chrome://, internal schemes, legacy/HTTP Web Store, file://, and wrapped restricted URLs', () => {
    const cases: [string, string][] = [
      ['chrome://settings', 'Cannot access a chrome:// URL'],
      ['view-source:chrome://version', 'Cannot access a chrome:// URL'],
      [
        'devtools://devtools/bundled/inspector.html',
        'Cannot access contents of the page. Extension manifest must request permission to access the respective host.'
      ],
      [
        'chrome-untrusted://media-app/',
        'Cannot access contents of the page. Extension manifest must request permission to access the respective host.'
      ],
      [
        'orca-extension-api://call',
        'Cannot access contents of the page. Extension manifest must request permission to access the respective host.'
      ],
      ['http://chromewebstore.google.com/', 'The extensions gallery cannot be scripted.'],
      [
        'https://chrome.google.com/webstore/category/extensions',
        'The extensions gallery cannot be scripted.'
      ],
      ['http://chrome.google.com/webstore', 'The extensions gallery cannot be scripted.'],
      [
        'view-source:https://chromewebstore.google.com/detail/abc',
        'The extensions gallery cannot be scripted.'
      ],
      [
        'blob:https://chromewebstore.google.com/550e8400-e29b-41d4-a716-446655440000',
        'The extensions gallery cannot be scripted.'
      ],
      ['view-source:file:///etc/hosts', 'Cannot capture a file:// page without file access.'],
      [
        'blob:file:///550e8400-e29b-41d4-a716-446655440000',
        'Cannot capture a file:// page without file access.'
      ],
      [
        `view-source:chrome-extension://${OTHER_EXT_ID}/popup.html`,
        'Cannot access a chrome-extension:// URL of different extension'
      ],
      [
        `blob:chrome-extension://${OTHER_EXT_ID}/550e8400-e29b-41d4-a716-446655440000`,
        'Cannot access a chrome-extension:// URL of different extension'
      ],
      [
        'chrome-extension://invalid-id/popup.html',
        'Cannot access a chrome-extension:// URL of different extension'
      ]
    ]

    for (const [url, expected] of cases) {
      expect(captureVisibleTabDenial(EXT_ID, ['<all_urls>'], true, url), url).toBe(expected)
    }
  })

  it('allows normal web pages, own extension pages, and web view-source/blob URLs when granted', () => {
    for (const url of [
      'https://example.com/app',
      'http://localhost:3000/',
      `chrome-extension://${EXT_ID}/options.html`,
      `view-source:chrome-extension://${EXT_ID}/options.html`,
      'view-source:https://example.com/',
      'blob:https://example.com/550e8400-e29b-41d4-a716-446655440000',
      'about:blank'
    ]) {
      expect(captureVisibleTabDenial(EXT_ID, ['<all_urls>'], false, url), url).toBeNull()
      expect(captureVisibleTabDenial(EXT_ID, [], true, url), url).toBeNull()
    }
    expect(captureVisibleTabDenial(EXT_ID, [], false, 'https://example.com/app')).toBe(
      "Either the '<all_urls>' or 'activeTab' permission is required."
    )
  })
})
