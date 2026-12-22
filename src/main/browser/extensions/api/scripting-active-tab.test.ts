import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createContext, runInContext } from 'node:vm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BROWSER_EXTENSION_WORKER_TOKEN_FILE } from '../../../../shared/browser/extensions/browser-extension-worker-api'
const tabs = new Map<number, ReturnType<typeof mkTab>>()
vi.mock('electron', () => ({ webContents: { fromId: (id: number) => tabs.get(id) } }))
vi.mock('../tabs-and-windows/browser-extension-tab-model', () => ({
  requireCallerTab: (c: { session: Electron.Session }, id: number) => {
    const contents = tabs.get(id)
    if (!contents || contents.isDestroyed() || contents.session !== c.session) {
      throw new Error(`No tab: ${id}`)
    }
    return { contents }
  }
}))
import * as activeTab from '../permissions/browser-extension-active-tab'
import { startBrowserExtensionDocument } from '../tabs-and-windows/browser-extension-document-ids'
import * as targets from './scripting-active-tab-targets'
import * as scripting from './scripting-active-tab'
const stub = <T>(v: unknown): T =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double supplies only the Electron members read by activeTab scripting.
  v as T
const [EXT, OTHER, HOST_ERR] = [
  'a'.repeat(32),
  'b'.repeat(32),
  'Cannot access contents of the page.'
]
const [S1, S2] = [stub<Electron.Session>({}), stub<Electron.Session>({})]
const mkFrame = (url: string, parent: unknown = null, id = 1, origin?: string) => {
  const framesInSubtree: unknown[] = []
  const f = {
    parent,
    frameTreeNodeId: id,
    url,
    origin: origin ?? (URL.parse(url)?.origin || 'null'),
    framesInSubtree,
    isDestroyed: () => false,
    executeJavaScript: vi.fn(async (code: string) => code)
  }
  return (framesInSubtree.push(f), f)
}
const mkTab = (id: number, url: string, session = S1) => {
  const tab = Object.assign(new EventEmitter(), {
    id,
    session,
    url,
    destroyed: false,
    mainFrame: mkFrame(url),
    isDestroyed: () => tab.destroyed,
    getURL: () => tab.url
  })
  return (tabs.set(id, tab), tab)
}
const mkCaller = (path: string, permissions: string[], id = EXT) => ({
  extension: stub<Electron.Extension>({ id, path, manifest: { permissions } }),
  session: S1,
  browserProfileId: 'p1'
})
const exec = (c: ReturnType<typeof mkCaller>, tabId: number, files = ['content.js']) =>
  scripting.executeActiveTabScript(c, { target: { tabId }, files, world: 'MAIN' })
describe('activeTab scripting security boundary', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'orca-at-'))
    writeFileSync(join(dir, 'content.js'), "/* hdr */\n'use strict';\nwindow.__ran = 1;")
    writeFileSync(join(dir, 'a\u2028b.js'), '"ok";')
    writeFileSync(join(dir, BROWSER_EXTENSION_WORKER_TOKEN_FILE), '{"token":"secret"}')
  })
  afterEach(() => {
    tabs.forEach((_, id) => activeTab.revokeBrowserExtensionActiveTab(id))
    tabs.clear()
    rmSync(dir, { recursive: true, force: true })
  })
  it('enforces grant scope, permission requirement, and revocation lifecycle', async () => {
    const c = mkCaller(dir, ['activeTab', 'scripting'])
    const noPerm = mkCaller(dir, ['scripting'], OTHER)
    const t1 = mkTab(101, 'http://localhost:8080/a')
    mkTab(102, 'http://localhost:8080/b')
    const s2 = mkTab(103, 'https://example.com/other', S2)
    await expect(exec(c, 101)).rejects.toThrow(HOST_ERR)
    activeTab.grantBrowserExtensionActiveTab(noPerm.extension, 101)
    await expect(exec(noPerm, 101)).rejects.toThrow(HOST_ERR)
    activeTab.grantBrowserExtensionActiveTab(c.extension, 101)
    const firstGrant = targets.requireActiveTabGrant(c, 101)
    activeTab.grantBrowserExtensionActiveTab(c.extension, 101)
    expect(targets.grantMatches(c, firstGrant)).toBe(false)
    expect(String((await exec(c, 101))[0].result)).toContain(
      '\'use strict\';\nif(location.origin!=="http://localhost:8080"'
    )
    expect(String((await exec(c, 101, ['a\u2028b.js']))[0].result)).toContain('a%E2%80%A8b.js')
    await expect(exec(c, 102)).rejects.toThrow(HOST_ERR)
    for (const fn of [
      () => activeTab.revokeBrowserExtensionActiveTab(101),
      () => startBrowserExtensionDocument(stub<Electron.WebFrameMain>(t1.mainFrame)),
      () => (t1.url = 'https://other.example/next'),
      () => (
        activeTab.grantBrowserExtensionActiveTab(c.extension, s2.id),
        activeTab.revokeBrowserExtensionActiveTabInSession(S1, EXT)
      ),
      () => (t1.destroyed = true)
    ]) {
      t1.url = 'http://localhost:8080/a'
      activeTab.grantBrowserExtensionActiveTab(c.extension, 101)
      fn()
      expect(activeTab.hasBrowserExtensionActiveTab(EXT, 101)).toBe(false)
    }
    expect(activeTab.hasBrowserExtensionActiveTab(EXT, s2.id)).toBe(true)
  })
  it('blocks restricted URLs, cross-origin frames, path escapes, hoisting/splice, and leaks', async () => {
    const c = mkCaller(dir, ['activeTab', 'scripting'])
    for (const [url, err] of [
      ['chrome://settings', 'chrome:// URL'],
      [`chrome-extension://${OTHER}/p.html`, 'different extension'],
      ['devtools://devtools/bundled/inspector.html', HOST_ERR],
      ['orca://browser-home', HOST_ERR],
      ['file:///etc/passwd', HOST_ERR],
      ['https://chromewebstore.google.com/detail/foo', 'gallery cannot be scripted'],
      ['https://chrome.google.com/webstore/detail/foo', 'gallery cannot be scripted'],
      ['https://chrome.google.com/404', 'gallery cannot be scripted']
    ] as const) {
      mkTab(401, url)
      activeTab.grantBrowserExtensionActiveTab(c.extension, 401)
      expect([
        activeTab.hasBrowserExtensionActiveTab(EXT, 401),
        activeTab.browserExtensionActiveTabCovers(EXT, 401, url)
      ]).toEqual([true, false])
      await expect(exec(c, 401)).rejects.toThrow(err)
    }
    const tab = mkTab(501, 'https://app.example/index.html')
    const run = (target: { tabId: number; allFrames?: boolean; frameIds?: number[] }) =>
      scripting.executeActiveTabScript(c, { target, funcSource: '()=>1', world: 'MAIN' })
    tab.mainFrame.framesInSubtree = [
      tab.mainFrame,
      mkFrame('https://app.example/child.html', tab.mainFrame, 2),
      mkFrame('about:blank', tab.mainFrame, 3, 'https://app.example'),
      mkFrame('https://evil.example/frame.html', tab.mainFrame, 4),
      mkFrame('about:srcdoc', tab.mainFrame, 5, 'null')
    ]
    activeTab.grantBrowserExtensionActiveTab(c.extension, 501)
    expect((await run({ tabId: 501, allFrames: true })).map((r) => r.frameId)).toEqual([0, 2, 3])
    await expect(run({ tabId: 501, frameIds: [4] })).rejects.toThrow(HOST_ERR)
    await expect(exec(c, 501, ['../escape.js'])).rejects.toThrow('Could not load')
    await expect(exec(c, 501, [BROWSER_EXTENSION_WORKER_TOKEN_FILE])).rejects.toThrow('Could not')
    expect(() =>
      targets.buildFunctionCode('0);function fetch(){};((x)=>x', [], 'https://a.example')
    ).toThrow('serialized')
    expect(targets.buildFunctionCode('async(x)=>x+1', [1], 'https://a.example')).toContain(
      'async(x)=>x+1'
    )
    const realFetch = () => 'real'
    const mkCtx = (o: string, loc = { origin: o, href: `${o}/` }) => {
      const w: Record<string, unknown> = { location: loc, origin: o, fetch: realFetch }
      return createContext(Object.assign(w, { window: w, top: w }))
    }
    const wrap = (codes: string[], iso = false) =>
      targets.wrapFilesWithOriginGuard(
        codes.map((code) => ({ code, url: '' })),
        'https://a.example',
        iso
      ).code
    const M = targets.ORIGIN_MISMATCH_SENTINEL
    const [aCtx, bCtx] = [mkCtx('https://a.example'), mkCtx('https://b.example')]
    const blank = mkCtx('https://a.example', { origin: 'null', href: 'about:blank' })
    const badIso = `throw Object.assign(new Error('x'),{${targets.UNSUPPORTED_KEY}:'chrome.storage'})`
    expect([
      runInContext(wrap(['function fetch(){}\nlet s=1;\n"ok";']), bCtx),
      bCtx.fetch === realFetch,
      runInContext('let s=7;s', bCtx),
      runInContext(wrap(['let v=41;', 'v+1;']), aCtx),
      runInContext(wrap(['let emptyCompletion=1;']), aCtx),
      runInContext(wrap([badIso], true), aCtx),
      runInContext(wrap(['"hit";']), blank),
      wrap([`${' '.repeat(5_000)}${'/*a*/'.repeat(100)}1;`]).includes('location.origin!==')
    ]).toEqual([M, true, 7, 42, undefined, `${targets.UNSUPPORTED_PREFIX}chrome.storage`, M, true])
    const em = new EventEmitter()
    const raced = targets.raceTabLifetime(stub<Electron.WebContents>(em), new Promise(() => {}))
    em.emit('did-navigate')
    await expect(raced).rejects.toThrow('navigated or closed')
    expect(em.eventNames()).toEqual([])
  })
})
