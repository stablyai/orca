import { EventEmitter } from 'node:events'
import { app } from 'electron'
import { expect, it, vi } from 'vitest'
import {
  admitBrowserPageAttach,
  associateBrowserPageAttach,
  claimBrowserPageFirstLoad,
  closeBrowserMemoryPage,
  hasPendingBrowserPageAttach,
  prepareBrowserPageAttach,
  waitForBrowserPageReady
} from '../../browser/guest-lifecycle/browser-page-memory'
import { pages } from '../../browser/guest-lifecycle/browser-page-memory-state'
import { browserSessionRegistry } from '../../browser/sessions/profiles/browser-session-registry'
import { gateWebviewAttachForSessionInit } from './webview-first-load-hold'

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  return { app: new EventEmitter(), session: {} }
})
vi.mock('../../browser/sessions/partition-policies/browser-session-partition-policies', () => ({}))
vi.mock('../../browser/extensions/profile-sessions/browser-extension-session-loader', () => ({}))

function attachDuringClear(finishLoad?: Promise<void>) {
  const { id, partition } = browserSessionRegistry.getDefaultProfile()
  const pageId = 'clearing'
  const url = 'https://example.com/callback?code=one-use'
  const marker = prepareBrowserPageAttach(pageId, 7, partition, url)
  const release = browserSessionRegistry.beginCookieClear(partition)
  const attachArgument = admitBrowserPageAttach(marker, 7, partition)
  const loads: string[] = []
  let committed = ''
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the attach event surface is used.
  const embedder = Object.assign(new EventEmitter(), {
    id: 7,
    isDestroyed: () => false,
    send: vi.fn()
  }) as unknown as Electron.WebContents
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: models a guest before its first navigation.
  const guest = Object.assign(new EventEmitter(), {
    id: 8,
    hostWebContents: embedder,
    isDestroyed: () => false,
    getType: () => 'webview',
    getURL: () => committed,
    stop: () => {},
    isLoadingMainFrame: () => false,
    navigationHistory: { restore: async () => {} },
    loadURL: async (address: string) => {
      loads.push(address)
      guest.emit('did-start-navigation', { url: address, isMainFrame: true, isSameDocument: false })
      if (finishLoad) {
        await finishLoad
      }
      committed = address
      guest.emit('did-navigate', {}, address)
      guest.emit('did-finish-load')
    }
  }) as unknown as Electron.WebContents
  gateWebviewAttachForSessionInit({
    embedder,
    params: { src: marker },
    partition,
    attachArgument,
    extensionProfileId: id,
    isProfilePartition: true
  })
  associateBrowserPageAttach(guest)
  app.emit('web-contents-created', {}, guest)
  embedder.emit('did-attach-webview', {}, guest)
  return { guest, pageId, partition, release, loads, url }
}

it('keeps commands waiting through successive clears and the admitted first load', async () => {
  const finish = Promise.withResolvers<void>()
  const { guest, pageId, partition, release, loads, url } = attachDuringClear(finish.promise)
  try {
    const command = waitForBrowserPageReady(pageId, guest).then(() => guest.getURL())
    await new Promise<void>((resolve) => setImmediate(resolve))
    release?.()
    const releaseAgain = browserSessionRegistry.beginCookieClear(partition)
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(loads).toEqual([])
    releaseAgain?.()
    await new Promise<void>((resolve) => setImmediate(resolve))
    const first = claimBrowserPageFirstLoad(pageId, url)
    expect(first?.guest).toBe(guest)
    finish.resolve()
    expect(await command).toBe(url)
    await first?.load
    expect(loads).toEqual([url])
  } finally {
    closeBrowserMemoryPage(pageId)
  }
})

it('commits the latest address through the held history restore before reporting the page ready', async () => {
  const { guest, pageId, release, loads, url } = attachDuringClear()
  try {
    pages.get(pageId)!.history = { entries: [{ url, title: 'Saved page' }], index: 0 }
    const ready = waitForBrowserPageReady(pageId, guest)
    const replaced = guest.loadURL('https://example.com/replaced').catch((error) => error)
    const latest = guest.loadURL('https://example.com/latest')
    expect(loads).toEqual([])
    release?.()
    await latest
    expect(await replaced).toMatchObject({ errno: -3 })
    expect(loads).toEqual(['https://example.com/latest'])
    await ready
  } finally {
    release?.()
    closeBrowserMemoryPage(pageId)
  }
})

it('aborts a stopped request without falling back to the marker and accepts a later retry', async () => {
  const { guest, pageId, release, loads, url } = attachDuringClear()
  try {
    pages.get(pageId)!.history = { entries: [{ url, title: 'Saved page' }], index: 0 }
    const latest = 'https://example.com/latest'
    const load = guest.loadURL(latest)
    const ready = waitForBrowserPageReady(pageId, guest)
    guest.stop()
    await expect(load).rejects.toMatchObject({ errno: -3 })
    await expect(ready).rejects.toMatchObject({ errno: -3 })
    release?.()
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(loads).toEqual([])
    expect(hasPendingBrowserPageAttach(guest)).toBe(false)
    await guest.loadURL(latest)
    await waitForBrowserPageReady(pageId, guest)
    expect(loads).toEqual([latest])
  } finally {
    release?.()
    closeBrowserMemoryPage(pageId)
  }
})

it('discards the held first load if its profile is deleted during the clear', async () => {
  const { guest, pageId, release, loads } = attachDuringClear()
  const owner = vi.spyOn(browserSessionRegistry, 'profileIdForPartition').mockReturnValue(null)
  try {
    const ready = waitForBrowserPageReady(pageId, guest)
    release?.()
    await expect(ready).rejects.toThrow('browser_profile_deleted')
    expect(hasPendingBrowserPageAttach(guest)).toBe(false)
    expect(loads).toEqual([])
  } finally {
    owner.mockRestore()
    closeBrowserMemoryPage(pageId)
  }
})
