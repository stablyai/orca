import { expect, it } from 'vitest'
import {
  filterAuthorizedDebuggerCookies,
  isDebuggableUrl,
  screenDebuggerCommand
} from './browser-extension-debugger-policy'

const EXTENSION = 'a'.repeat(32)
const OTHER = 'b'.repeat(32)

it('keeps the debugger off local files, privileged pages, other extensions and the store', () => {
  for (const url of [
    'file:///etc/passwd',
    'chrome://settings',
    'devtools://devtools/bundled/inspector.html',
    'view-source:https://example.com/',
    `chrome-extension://${OTHER}/page.html`,
    `blob:chrome-extension://${OTHER}/1234`,
    'https://chromewebstore.google.com/detail/x'
  ]) {
    expect(isDebuggableUrl(EXTENSION, url), url).toBe(false)
  }
  for (const url of ['https://example.com/', 'about:blank', `chrome-extension://${EXTENSION}/a`]) {
    expect(isDebuggableUrl(EXTENSION, url), url).toBe(true)
  }
})

it('refuses commands that reach past site storage, independent cookie grants, file access or OS clipboard', () => {
  const access = {
    extensionId: EXTENSION,
    targetUrl: 'https://app.example.com/dashboard',
    hostPatterns: ['https://*.allowed.test/*'],
    hasCookiesPermission: true
  }
  for (const [method, params] of [
    ['Target.getTargets', {}],
    ['Target.attachToTarget', { targetId: 'another-tab' }],
    ['Browser.close', {}],
    ['Tracing.start', {}],
    ['Page.captureSnapshot', {}],
    ['Input.emulateTouchFromMouseEvent', { type: 'mousePressed', x: 1, y: 1, button: 'left' }],
    ['Emulation.setVisibleSize', { width: 800, height: 600 }],
    ['Storage.getCookies', {}],
    ['Storage.setCookies', { cookies: [] }],
    ['Storage.clearCookies', {}],
    ['Storage.setSharedStorageTracking', { enable: true }],
    ['Storage.unknownFutureCommand', {}],
    ['Network.getAllCookies', {}],
    ['Storage.getCookies', { browserContextId: 'another-profile' }],
    ['DOM.setFileInputFiles', { files: ['/etc/passwd'] }],
    ['Input.dispatchDragEvent', { data: { files: ['/etc/passwd'] } }],
    ['Input.dispatchKeyEvent', { type: 'keyDown', key: 'v', commands: ['paste'] }],
    ['Input.dispatchKeyEvent', { type: 'keyDown', key: 'c', commands: ['copy'] }],
    ['Input.dispatchKeyEvent', { type: 'keyDown', key: 'x', commands: ['cut'] }],
    ['Input.dispatchKeyEvent', { type: 'keyDown', key: 'v', commands: ['PasteAndMatchStyle'] }],
    ['Page.navigate', { url: 'file:///etc/passwd' }],
    ['Network.loadNetworkResource', { frameId: 'f', url: 'file:///etc/passwd' }],
    ['Network.loadNetworkResource', { frameId: 'f', url: 'https://chromewebstore.google.com/' }],
    ['Network.clearBrowserCookies', {}],
    // Attached targetUrl alone does not grant cookie access without a matching host grant.
    ['Network.getCookies', {}],
    ['Network.getCookies', { urls: ['https://app.example.com/'] }],
    ['Network.setCookie', { name: 'sid', value: '1', url: 'https://app.example.com/' }],
    ['Network.getCookies', { urls: ['https://bank.test/'] }],
    ['Network.setCookie', { name: 'sid', value: '1', domain: '.example.com' }],
    ['Network.deleteCookies', { name: 'sid', domain: 'bank.test' }],
    ['Storage.clearDataForOrigin', { origin: 'https://bank.test', storageTypes: 'all' }],
    ['Storage.clearDataForStorageKey', { storageKey: 'https://bank.test/^0', storageTypes: 'all' }],
    // Cookie-bearing storage clears on the attached origin still require a matching host grant.
    ['Storage.clearDataForOrigin', { origin: 'https://app.example.com', storageTypes: 'all' }],
    [
      'Storage.clearDataForOrigin',
      { origin: 'https://app.example.com', storageTypes: 'local_storage,cookies' }
    ],
    [
      'Storage.clearDataForStorageKey',
      { storageKey: 'https://app.example.com/^0', storageTypes: 'cookies' }
    ],
    ['Storage.clearDataForOrigin', { origin: 'https://app.example.com', storageTypes: '' }],
    [
      'Storage.deleteStorageBucket',
      { bucket: { storageKey: 'https://bank.test/', name: 'offline' } }
    ],
    ['Storage.deleteStorageBucket', {}],
    ['CacheStorage.requestCacheNames', {}],
    ['CacheStorage.requestEntries', { cacheId: 'https://bank.test/|v1' }]
  ] as const) {
    expect(screenDebuggerCommand(access, method, params).refusal, method).not.toBeNull()
  }

  // Host grants without the `cookies` permission still cannot read or mutate cookies.
  const withoutCookiesPermission = {
    extensionId: EXTENSION,
    targetUrl: 'https://api.allowed.test/v1',
    hostPatterns: ['<all_urls>'],
    hasCookiesPermission: false
  }
  expect(
    screenDebuggerCommand(withoutCookiesPermission, 'Network.getCookies', {}).refusal
  ).toContain("'cookies' permission")
  expect(
    screenDebuggerCommand(withoutCookiesPermission, 'Network.setCookie', {
      name: 'sid',
      value: '1',
      url: 'https://api.allowed.test/'
    }).refusal
  ).toContain("'cookies' permission")
  expect(
    screenDebuggerCommand(withoutCookiesPermission, 'Storage.clearDataForOrigin', {
      origin: 'https://api.allowed.test',
      storageTypes: 'cookies'
    }).refusal
  ).toContain("'cookies' permission")

  // Even with `cookies` + `<all_urls>`, Chrome Web Store cookies stay off-limits.
  expect(
    screenDebuggerCommand(
      {
        extensionId: EXTENSION,
        targetUrl: 'https://example.com/',
        hostPatterns: ['<all_urls>'],
        hasCookiesPermission: true
      },
      'Network.getCookies',
      { urls: ['https://chromewebstore.google.com/'] }
    ).refusal
  ).not.toBeNull()

  expect(
    screenDebuggerCommand(access, 'Input.dispatchKeyEvent', {
      type: 'keyDown',
      key: 'a',
      commands: ['selectAll']
    }).refusal
  ).toBeNull()
  expect(
    screenDebuggerCommand(access, 'Storage.deleteStorageBucket', {
      bucket: { storageKey: 'https://app.example.com/^0', name: 'offline' }
    }).refusal
  ).toBeNull()
  expect(
    screenDebuggerCommand(withoutCookiesPermission, 'Storage.clearDataForOrigin', {
      origin: 'https://api.allowed.test',
      storageTypes: 'local_storage,indexeddb'
    }).refusal
  ).toBeNull()
  expect(
    screenDebuggerCommand(access, 'Storage.clearDataForOrigin', {
      origin: 'https://api.allowed.test',
      storageTypes: 'all'
    }).refusal
  ).toBeNull()
  expect(
    screenDebuggerCommand(access, 'Network.setCookie', {
      name: 'sid',
      value: '1',
      url: 'https://api.allowed.test/'
    }).refusal
  ).toBeNull()

  const withAttachedHostGrant = {
    extensionId: EXTENSION,
    targetUrl: 'https://app.example.com/dashboard',
    hostPatterns: ['https://*.example.com/*'],
    hasCookiesPermission: true
  }
  expect(screenDebuggerCommand(withAttachedHostGrant, 'Network.getCookies', {})).toEqual({
    refusal: null,
    params: { urls: ['https://app.example.com/dashboard'] }
  })
  expect(
    filterAuthorizedDebuggerCookies(withAttachedHostGrant, ['https://app.example.com/dashboard'], {
      cookies: [
        { name: 'parent', domain: '.example.com', path: '/', secure: true },
        { name: 'other', domain: '.bank.test', path: '/', secure: true },
        { name: 'store', domain: 'chromewebstore.google.com', path: '/', secure: true }
      ]
    })
  ).toEqual({
    cookies: [{ name: 'parent', domain: '.example.com', path: '/', secure: true }]
  })
})
