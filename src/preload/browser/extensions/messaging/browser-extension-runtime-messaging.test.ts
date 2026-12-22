import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  installBrowserExtensionSenderTabActive,
  type BrowserExtensionActiveTabsSync
} from './browser-extension-runtime-messaging'

type NativeListener = (...args: unknown[]) => unknown

function makeNativeEvent() {
  const listeners = new Set<NativeListener>()
  return {
    addListener: vi.fn((cb: NativeListener) => void listeners.add(cb)),
    removeListener: vi.fn((cb: NativeListener) => void listeners.delete(cb)),
    emitAll: (...args: unknown[]) => [...listeners].map((cb) => cb(...args))
  }
}

function installSerialized(sync: BrowserExtensionActiveTabsSync): void {
  // Proves contextBridge.executeInMainWorld self-containedness (no outer closure references).
  const run = new Function(
    'activeTabs',
    `return (${installBrowserExtensionSenderTabActive.toString()})(activeTabs)`
  )
  run(sync)
}

const makeTab = (id: number, active = false) => ({
  id,
  active,
  highlighted: active,
  selected: active
})

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object'

describe('installBrowserExtensionSenderTabActive', () => {
  const root: { chrome?: unknown; browser?: unknown } = globalThis
  const origChrome = root.chrome
  const origBrowser = root.browser

  afterEach(() => {
    root.chrome = origChrome
    root.browser = origBrowser
  })

  it('patches sender.tab across messaging events, preserves multi-listener returns, and subscribes once', () => {
    const nativeOnMessage = makeNativeEvent()
    const nativeOnConnect = makeNativeEvent()
    const chromeRuntime = {
      onMessage: nativeOnMessage,
      onMessageExternal: makeNativeEvent(),
      onConnect: nativeOnConnect,
      onConnectExternal: makeNativeEvent()
    }
    const browserRuntime = { ...chromeRuntime }
    root.chrome = { runtime: chromeRuntime }
    root.browser = { runtime: browserRuntime }

    let onChangeHandler: ((ids: number[] | null) => void) | undefined
    const subscribe = vi.fn(() => [42])
    installSerialized({
      subscribe,
      onChange: (handler) => {
        onChangeHandler = handler
      }
    })
    const fireChange = (ids: number[] | null) => onChangeHandler?.(ids)
    expect(subscribe).not.toHaveBeenCalled()

    const seen: unknown[] = []
    const trueListener = (_msg: unknown, sender: unknown) => {
      seen.push(sender)
      return true
    }
    const promiseResult = Promise.resolve({ logins: ['bob'] })
    const promiseListener = () => promiseResult
    chromeRuntime.onMessage.addListener(trueListener)
    chromeRuntime.onMessage.addListener(promiseListener)

    // Both native return values (true AND Promise) reach Chromium independently.
    const activeSender = { tab: makeTab(42) }
    const results = nativeOnMessage.emitAll({ action: 'get' }, activeSender, vi.fn())
    expect(results).toEqual([true, promiseResult])
    expect(seen[0]).toEqual({ tab: makeTab(42, true) })

    // Connect event patches port.sender in place and preserves port identity.
    const seenPorts: unknown[] = []
    browserRuntime.onConnect.addListener((port: unknown) => void seenPorts.push(port))
    const port = { name: 'keepass', sender: { tab: makeTab(42) } }
    nativeOnConnect.emitAll(port)
    expect(seenPorts[0]).toBe(port)
    expect(port.sender.tab.active).toBe(true)

    // Inactive tab reuses sender untouched; profile switch clears active tabs.
    const inactiveSender = { tab: makeTab(99) }
    nativeOnMessage.emitAll({ action: 'bg' }, inactiveSender, vi.fn())
    expect(seen[1]).toBe(inactiveSender)
    fireChange([])
    nativeOnMessage.emitAll({ action: 'after-switch' }, activeSender, vi.fn())
    expect(seen[2]).toBe(activeSender)

    // Stream drop invalidation (null) fails closed to native sender.tab until a fresh snapshot arrives.
    fireChange([42])
    fireChange(null)
    nativeOnMessage.emitAll({ action: 'after-drop' }, activeSender, vi.fn())
    expect(seen[3]).toBe(activeSender)

    // Removing and re-adding listeners keeps the single document-lifetime subscription.
    chromeRuntime.onMessage.removeListener(trueListener)
    chromeRuntime.onMessage.removeListener(promiseListener)
    chromeRuntime.onMessage.addListener(trueListener)
    expect(subscribe).toHaveBeenCalledTimes(1)
  })

  it('waits on cold wakeup without hijacking unanswered replies or clobbering when unsynced', async () => {
    const nativeOnMessage = makeNativeEvent()
    const chromeRuntime = { onMessage: nativeOnMessage }
    root.chrome = { runtime: chromeRuntime }
    root.browser = undefined

    let onChangeHandler: ((ids: number[] | null) => void) | undefined
    let resolveReady: () => void = () => {}
    const ready = new Promise<void>((resolve) => {
      resolveReady = resolve
    })

    installSerialized({
      subscribe: () => null,
      onChange: (handler) => {
        onChangeHandler = handler
      },
      whenReady: () => ready
    })

    const notifyChange = (ids: number[] | null) => onChangeHandler?.(ids)
    const received: boolean[] = []
    chromeRuntime.onMessage.addListener((msg: unknown, sender: unknown, respond: unknown) => {
      const tab = isRecord(sender) && isRecord(sender.tab) ? sender.tab : null
      received.push(tab?.active === true)
      if (isRecord(msg) && msg.handle === true && typeof respond === 'function') {
        respond({ logins: ['alice'] })
      }
    })

    const handledRespond = vi.fn()
    const ignoredRespond = vi.fn()
    const sender = { tab: makeTab(5) }
    expect(nativeOnMessage.emitAll({ handle: true }, sender, handledRespond)).toEqual([true])
    expect(nativeOnMessage.emitAll({ handle: false }, sender, ignoredRespond)).toEqual([true])
    expect(received).toEqual([])

    notifyChange([5])
    resolveReady()
    await ready
    await Promise.resolve()

    expect(received).toEqual([true, true])
    expect(handledRespond).toHaveBeenCalledWith({ logins: ['alice'] })
    // Ignored message must NOT call sendResponse(undefined) (would hijack a popup's reply).
    expect(ignoredRespond).not.toHaveBeenCalled()
  })

  it('leaves sender.tab untouched when no snapshot has arrived', () => {
    const nativeOnMessage = makeNativeEvent()
    const chromeRuntime = { onMessage: nativeOnMessage }
    root.chrome = { runtime: chromeRuntime }
    root.browser = undefined

    installSerialized({ subscribe: () => null, onChange: () => {} })
    const seen: unknown[] = []
    chromeRuntime.onMessage.addListener((_msg: unknown, sender: unknown) => void seen.push(sender))

    const nativeActive = { tab: makeTab(12, true) }
    nativeOnMessage.emitAll({}, nativeActive, vi.fn())
    expect(seen[0]).toBe(nativeActive)
  })
})
