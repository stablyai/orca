import { afterEach, describe, expect, it, vi } from 'vitest'
import { installContentScriptRelayFilter } from './browser-extension-content-script-relay'

type Listener = (...args: unknown[]) => unknown

function installChrome(activeTabs: unknown[]): {
  deliver: (sender: unknown) => unknown
  activate: (tabId: number) => void
  replace: (addedTabId: number, removedTabId: number) => void
} {
  const nativeListeners: Listener[] = []
  const activatedListeners: Listener[] = []
  const replacedListeners: Listener[] = []
  const runtime: { id: string; onMessage: Record<string, (listener: Listener) => unknown> } = {
    id: 'ext',
    onMessage: {
      addListener: (listener: Listener) => nativeListeners.push(listener),
      removeListener: () => {}
    }
  }
  vi.stubGlobal('chrome', {
    runtime,
    tabs: {
      query: () => Promise.resolve(activeTabs),
      onActivated: { addListener: (listener: Listener) => activatedListeners.push(listener) },
      onReplaced: { addListener: (listener: Listener) => replacedListeners.push(listener) }
    }
  })
  installContentScriptRelayFilter()
  const seen: unknown[] = []
  // The filter has swapped runtime.onMessage for its wrapper, as an extension would see it.
  runtime.onMessage.addListener((_message: unknown, sender: unknown) => {
    seen.push(sender)
  })
  return {
    deliver: (sender) => {
      nativeListeners.forEach((listener) => listener({ action: 'retrieve' }, sender, () => {}))
      return seen.at(-1)
    },
    activate: (tabId) => activatedListeners.forEach((listener) => listener({ tabId, windowId: 1 })),
    replace: (addedTabId, removedTabId) =>
      replacedListeners.forEach((listener) => listener(addedTabId, removedTabId))
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('installContentScriptRelayFilter sender.tab.active', () => {
  it('marks the main window tab Orca reports active, though Electron always says inactive', async () => {
    const chrome = installChrome([
      { id: 9, windowType: 'popup' },
      { id: 7, windowType: 'normal' }
    ])
    await vi.waitFor(() =>
      expect(chrome.deliver({ id: 'ext', tab: { id: 7, active: false } })).toEqual({
        id: 'ext',
        tab: { id: 7, active: true }
      })
    )
    expect(chrome.deliver({ id: 'ext', tab: { id: 8, active: false } })).toEqual({
      id: 'ext',
      tab: { id: 8, active: false }
    })
  })

  it('follows tabs.onActivated when the user switches tabs', async () => {
    const chrome = installChrome([{ id: 7, windowType: 'normal' }])
    await vi.waitFor(() =>
      expect(chrome.deliver({ id: 'ext', tab: { id: 7, active: false } })).toMatchObject({
        tab: { active: true }
      })
    )
    chrome.activate(8)
    expect(chrome.deliver({ id: 'ext', tab: { id: 7, active: false } })).toMatchObject({
      tab: { active: false }
    })
    expect(chrome.deliver({ id: 'ext', tab: { id: 8, active: false } })).toMatchObject({
      tab: { active: true }
    })
  })

  it('follows tabs.onReplaced when the active discarded tab loads under a new id', async () => {
    const chrome = installChrome([{ id: 7, windowType: 'normal' }])
    await vi.waitFor(() =>
      expect(chrome.deliver({ id: 'ext', tab: { id: 7, active: false } })).toMatchObject({
        tab: { active: true }
      })
    )
    chrome.replace(9, 7)
    expect(chrome.deliver({ id: 'ext', tab: { id: 9, active: false } })).toMatchObject({
      tab: { active: true }
    })
    chrome.replace(11, 10)
    expect(chrome.deliver({ id: 'ext', tab: { id: 9, active: false } })).toMatchObject({
      tab: { active: true }
    })
  })
})
