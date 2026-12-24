import { EventEmitter } from 'node:events'
import { expect, it, vi } from 'vitest'

const emit = vi.hoisted(() => vi.fn())
const liveContents = vi.hoisted(() => new Map<number, Electron.WebContents>())
const pageByWebContentsId = vi.hoisted(() => new Map<number, string>())
const guestIdByPageId = vi.hoisted(() => new Map<string, number>())
const hostWebContents = vi.hoisted(() => ({ isDestroyed: () => false }))
const popoutWebContents = vi.hoisted(() => ({ isDestroyed: () => false }))

vi.mock('electron', () => ({
  webContents: {
    fromId: (id: number) => liveContents.get(id)
  }
}))
vi.mock('../../guest-lifecycle/manager/browser-manager', () => ({
  browserManager: {
    getTabIdForWebContentsId: (id: number) => pageByWebContentsId.get(id) ?? null,
    getGuestWebContentsId: (pageId: string) => guestIdByPageId.get(pageId) ?? null,
    getWebContentsIdByTabId: () => new Map()
  }
}))
vi.mock('../api-runtime/browser-extension-api-host', () => ({
  emitBrowserExtensionEvent: emit,
  getBrowserExtensionProfileIdForSession: () => null
}))
vi.mock('../api-runtime/browser-extension-contexts', () => ({
  syncBrowserExtensionActiveTabs: () => {}
}))
vi.mock('../browser-extension-support', () => ({
  isBrowserExtensionSupportEnabled: () => true
}))
vi.mock('../profile-sessions/browser-extension-page-start', () => ({
  whenBrowserExtensionsReadyForPage: () => null
}))
vi.mock('../tabs-and-windows/browser-extension-window-model', () => {
  const mainWindow = { id: 1, webContents: hostWebContents, isDestroyed: () => false }
  const popoutWindow = { id: 2, webContents: popoutWebContents, isDestroyed: () => false }
  return {
    WINDOW_ID_CURRENT: -2,
    getBrowserExtensionMainWindow: () => mainWindow,
    getBrowserExtensionWindow: (windowId: number) => {
      if (windowId === 1) {
        return { window: mainWindow, type: 'normal', isMain: true }
      }
      if (windowId === 2) {
        return { window: popoutWindow, type: 'popup', isMain: false }
      }
      return null
    },
    getLastFocusedBrowserExtensionWindowId: () => 1,
    getPopoutWindowForWebContents: (wc: unknown) =>
      wc === popoutWebContents ? popoutWindow : null,
    listPopoutWindowsInSession: () => []
  }
})

import {
  getBrowserExtensionNamespace,
  type BrowserExtensionCaller
} from '../api-runtime/browser-extension-namespace-registry'
import { registerTabGroupsNamespace } from '../api/tab-groups'
import { tabsGroupMethods } from '../api/tabs-group-methods'
import {
  TAB_GROUP_ID_NONE,
  createBrowserExtensionTabGroup,
  findBrowserExtensionTabGroup,
  getBrowserExtensionTabGroupId,
  setBrowserExtensionTabGroup
} from './browser-extension-tab-groups'
import {
  announceRegisteredBrowserExtensionTab,
  observeBrowserExtensionTabLifecycle
} from './browser-extension-tab-lifecycle'
import {
  markBrowserPageGuestEvicting,
  retainBrowserPageGuestOnWindowClose
} from './browser-extension-unloaded-pages'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tabGroups state keys on Session object identity.
const session = {} as Electron.Session
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tabGroups handlers read only caller.session and webContents.
const caller = {
  session,
  extension: { id: 'a'.repeat(32) },
  browserProfileId: 'default'
} as unknown as BrowserExtensionCaller

function createFakeGuest(
  id: number,
  guestHost: { isDestroyed: () => boolean } = hostWebContents
): Electron.WebContents & { destroy: () => void } {
  let destroyed = false
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: lifecycle observers read only these members.
  const guest = Object.assign(new EventEmitter(), {
    id,
    session,
    hostWebContents: guestHost,
    getType: () => 'webview',
    isDestroyed: () => destroyed,
    isLoading: () => false,
    isCurrentlyAudible: () => false,
    isAudioMuted: () => false,
    getURL: () => 'https://example.com/',
    getTitle: () => 'Example',
    destroy: () => {
      destroyed = true
      guest.emit('destroyed')
    }
  }) as unknown as Electron.WebContents & { destroy: () => void }
  liveContents.set(id, guest)
  return guest
}

it('preserves existing fields on undefined updates, defaults tabs.group to WINDOW_ID_CURRENT and rejects unsupported moves', () => {
  registerTabGroupsNamespace()
  const api = getBrowserExtensionNamespace('tabGroups')!
  const first = createBrowserExtensionTabGroup(session, 1)
  setBrowserExtensionTabGroup(session, 101, first.id)

  api.methods.update.invoke(caller, [
    first.id,
    { title: 'Claude', color: undefined, collapsed: undefined }
  ])
  expect(api.methods.get.invoke(caller, [first.id])).toEqual({
    id: first.id,
    windowId: 1,
    title: 'Claude',
    color: 'grey',
    collapsed: false,
    shared: false
  })
  expect(api.methods.query.invoke(caller, [{ title: 'Claude' }])).toHaveLength(1)

  // Calling tabs.group from a popout defaults a new group's destination to WINDOW_ID_CURRENT (the popout).
  const mainTab = createFakeGuest(150)
  pageByWebContentsId.set(150, 'page-main')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: popout caller overrides only webContents.
  const popoutCaller = {
    ...caller,
    webContents: popoutWebContents
  } as unknown as BrowserExtensionCaller
  expect(() => tabsGroupMethods.group.invoke(popoutCaller, [{ tabIds: [150] }])).toThrow(
    'Orca cannot move a tab to another window to group it'
  )
  const createdGroupId = tabsGroupMethods.group.invoke(caller, [{ tabIds: [150] }])
  expect(getBrowserExtensionTabGroupId(session, 150)).toBe(createdGroupId)
  pageByWebContentsId.delete(150)
  liveContents.delete(150)
  mainTab.destroy()

  emit.mockClear()
  expect(() => api.methods.move.invoke(caller, [first.id, { index: 0 }])).toThrow(
    'Orca cannot move tab groups'
  )
  expect(() => api.methods.move.invoke(caller, [first.id, { index: 0, windowId: 2 }])).toThrow(
    'Orca cannot move a tab group to another window'
  )
  expect(() => api.methods.move.invoke(caller, [first.id, { index: -2 }])).toThrow(
    'Invalid arguments'
  )
  expect(emit).not.toHaveBeenCalled()
})

it('keeps tab group membership across idle eviction and secondary-window teardown, dropping on real close', () => {
  const firstGuest = createFakeGuest(201)
  pageByWebContentsId.set(201, 'page-grouped')
  observeBrowserExtensionTabLifecycle(firstGuest)
  announceRegisteredBrowserExtensionTab('page-grouped', 201)

  const group = createBrowserExtensionTabGroup(session, 1)
  group.title = 'Session'
  setBrowserExtensionTabGroup(session, 201, group.id)

  // Idle eviction destroys the guest while keeping the saved page; a stale absent replacement id must not steal membership.
  guestIdByPageId.set('page-grouped', 999)
  markBrowserPageGuestEvicting('page-grouped')
  pageByWebContentsId.delete(201)
  liveContents.delete(201)
  firstGuest.destroy()
  guestIdByPageId.delete('page-grouped')
  expect(getBrowserExtensionTabGroupId(session, 999)).toBe(TAB_GROUP_ID_NONE)
  expect(findBrowserExtensionTabGroup(session, group.id)?.title).toBe('Session')

  // Secondary window mounts the page in a group originally bound to window 99, then closes while transferring saved pages back to main (window 1).
  group.windowId = 99
  let secondaryDestroyed = false
  const secondaryHost = { isDestroyed: () => secondaryDestroyed }
  const secondaryGuest = createFakeGuest(202, secondaryHost)
  pageByWebContentsId.set(202, 'page-grouped')
  observeBrowserExtensionTabLifecycle(secondaryGuest)
  announceRegisteredBrowserExtensionTab('page-grouped', 202)
  expect(getBrowserExtensionTabGroupId(session, 202)).toBe(group.id)

  // Even when Electron destroys the closing secondary host and guest before unregisterGuestsForRenderer runs:
  secondaryDestroyed = true
  pageByWebContentsId.delete(202)
  liveContents.delete(202)
  secondaryGuest.destroy()
  expect(findBrowserExtensionTabGroup(session, group.id)).toMatchObject({
    title: 'Session',
    windowId: 1
  })

  // And when unregisterGuestsForRenderer runs before guest destroy:
  const secondWindowGuest = createFakeGuest(203, { isDestroyed: () => false })
  pageByWebContentsId.set(203, 'page-grouped')
  observeBrowserExtensionTabLifecycle(secondWindowGuest)
  announceRegisteredBrowserExtensionTab('page-grouped', 203)
  expect(getBrowserExtensionTabGroupId(session, 203)).toBe(group.id)
  retainBrowserPageGuestOnWindowClose('page-grouped', secondWindowGuest)
  pageByWebContentsId.delete(203)
  liveContents.delete(203)
  secondWindowGuest.destroy()
  expect(findBrowserExtensionTabGroup(session, group.id)?.title).toBe('Session')

  // Reloading in main window inherits the preserved group, and a live announced replacement emits tabs.onUpdated.
  const reloadedGuest = createFakeGuest(204)
  pageByWebContentsId.set(204, 'page-grouped')
  observeBrowserExtensionTabLifecycle(reloadedGuest)
  announceRegisteredBrowserExtensionTab('page-grouped', 204)
  expect(getBrowserExtensionTabGroupId(session, 204)).toBe(group.id)

  const liveReplacementGuest = createFakeGuest(205)
  pageByWebContentsId.set(205, 'page-grouped')
  guestIdByPageId.set('page-grouped', 205)
  observeBrowserExtensionTabLifecycle(liveReplacementGuest)
  announceRegisteredBrowserExtensionTab('page-grouped', 205)
  expect(getBrowserExtensionTabGroupId(session, 205)).toBe(TAB_GROUP_ID_NONE)

  emit.mockClear()
  markBrowserPageGuestEvicting('page-grouped')
  pageByWebContentsId.delete(204)
  liveContents.delete(204)
  reloadedGuest.destroy()
  expect(getBrowserExtensionTabGroupId(session, 205)).toBe(group.id)
  expect(emit.mock.calls.some((call) => call[1] === 'tabs' && call[2] === 'onUpdated')).toBe(true)

  guestIdByPageId.delete('page-grouped')
  pageByWebContentsId.delete(205)
  liveContents.delete(205)
  liveReplacementGuest.destroy()
  expect(getBrowserExtensionTabGroupId(session, 205)).toBe(TAB_GROUP_ID_NONE)
  expect(findBrowserExtensionTabGroup(session, group.id)).toBeNull()
})
