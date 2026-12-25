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
  const root: { chrome?: unknown; browser?: unknown; clients?: unknown } = globalThis
  const origChrome = root.chrome
  const origBrowser = root.browser
  const origClients = root.clients

  afterEach(() => {
    root.chrome = origChrome
    root.browser = origBrowser
    root.clients = origClients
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

  it('settles deferred cold-start replies for ignored, thrown, rejected, and async multi-listener messages', async () => {
    const nativeOnMessage = makeNativeEvent()
    const chromeRuntime = { onMessage: nativeOnMessage }
    root.chrome = { runtime: chromeRuntime }
    root.browser = undefined
    root.clients = { matchAll: () => Promise.resolve([]) }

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
    let releaseAsyncRespond: () => void = () => {}
    let readdedCalls = 0
    chromeRuntime.onMessage.addListener((msg: unknown, sender: unknown, respond: unknown) => {
      const tab = isRecord(sender) && isRecord(sender.tab) ? sender.tab : null
      received.push(tab?.active === true)
      if (!isRecord(msg)) {
        return false
      }
      if (msg.kind === 'sync-respond' && typeof respond === 'function') {
        respond({ logins: ['alice'] })
        return false
      }
      if (msg.kind === 'sync-throw') {
        throw new Error('sync-boom')
      }
      if (msg.kind === 'reject-promise') {
        return Promise.reject(new Error('reject-boom'))
      }
      if (msg.kind === 'resolve-promise') {
        return Promise.resolve({ logins: ['carol'] })
      }
      return false
    })
    chromeRuntime.onMessage.addListener((msg: unknown, _sender: unknown, respond: unknown) => {
      if (isRecord(msg) && msg.kind === 'sync-throw' && typeof respond === 'function') {
        respond({ late: 'should-not-override-throw' })
        return false
      }
      if (isRecord(msg) && msg.kind === 'second-async' && typeof respond === 'function') {
        releaseAsyncRespond = () => respond({ from: 'second' })
        return true
      }
      return undefined
    })
    const removable = () => {
      readdedCalls += 1
      return true
    }
    chromeRuntime.onMessage.addListener(removable)

    const sender = { tab: makeTab(5) }
    const [syncReply, syncSecond] = nativeOnMessage.emitAll(
      { kind: 'sync-respond' },
      sender,
      vi.fn()
    )
    const [ignoredReply, ignoredSecond] = nativeOnMessage.emitAll(
      { kind: 'ignored' },
      sender,
      vi.fn()
    )
    const [throwReply] = nativeOnMessage.emitAll({ kind: 'sync-throw' }, sender, vi.fn())
    const [rejectReply] = nativeOnMessage.emitAll({ kind: 'reject-promise' }, sender, vi.fn())
    const [promiseReply] = nativeOnMessage.emitAll({ kind: 'resolve-promise' }, sender, vi.fn())
    const [secondAsyncReply] = nativeOnMessage.emitAll({ kind: 'second-async' }, sender, vi.fn())

    // Removing and re-adding before whenReady resolves must not deliver pre-removal messages to the new registration.
    chromeRuntime.onMessage.removeListener(removable)
    chromeRuntime.onMessage.addListener(removable)

    expect(syncSecond).toBeUndefined()
    expect(ignoredSecond).toBeUndefined()
    expect(received).toEqual([])

    notifyChange([5])
    resolveReady()
    await ready

    await expect(syncReply).resolves.toEqual({ logins: ['alice'] })
    await expect(ignoredReply).resolves.toBeUndefined()
    await expect(throwReply).rejects.toThrow('sync-boom')
    await expect(rejectReply).rejects.toThrow('reject-boom')
    await expect(promiseReply).resolves.toEqual({ logins: ['carol'] })
    expect(readdedCalls).toBe(0)

    // First listener ignored `second-async`, but second returned true; reply must wait for second.
    let secondSettled = false
    void Promise.resolve(secondAsyncReply).then(() => {
      secondSettled = true
    })
    await new Promise((resolve) => setImmediate(resolve))
    expect(secondSettled).toBe(false)
    releaseAsyncRespond()
    await expect(secondAsyncReply).resolves.toEqual({ from: 'second' })
    expect(received).toEqual([true, true, true, true, true, true])
  })

  it('does not prematurely settle ignored cold-start replies when another extension context exists', async () => {
    const flush = () => new Promise((resolve) => setImmediate(resolve))

    // Case 1: Service worker with an open extension window client.
    const workerOnMessage = makeNativeEvent()
    const workerRuntime = { onMessage: workerOnMessage }
    root.chrome = { runtime: workerRuntime }
    root.browser = undefined
    root.clients = {
      matchAll: () => Promise.resolve([{ url: 'chrome-extension://ext/popup.html' }])
    }

    let resolveWorkerReady: () => void = () => {}
    const workerReady = new Promise<void>((resolve) => {
      resolveWorkerReady = resolve
    })
    installSerialized({
      subscribe: () => null,
      onChange: () => {},
      whenReady: () => workerReady
    })

    let lateRespond: () => void = () => {}
    workerRuntime.onMessage.addListener((_msg: unknown, _sender: unknown, respond: unknown) => {
      if (typeof respond === 'function') {
        lateRespond = () => respond({ late: true })
      }
      return false
    })
    const [workerReply] = workerOnMessage.emitAll(
      { kind: 'for-popup' },
      { tab: makeTab(5) },
      vi.fn()
    )
    let workerSettled = false
    void Promise.resolve(workerReply).then(
      () => {
        workerSettled = true
      },
      () => {
        workerSettled = true
      }
    )
    resolveWorkerReady()
    await workerReady
    await flush()
    expect(workerSettled).toBe(false)
    // Late sendResponse after returning false must remain a no-op.
    lateRespond()
    await flush()
    expect(workerSettled).toBe(false)

    // Case 2: Extension page without clients.matchAll (even page-only without manifest.background) fails closed.
    const pageOnMessage = makeNativeEvent()
    const pageRuntime = {
      onMessage: pageOnMessage,
      getManifest: () => ({})
    }
    root.chrome = {
      extension: { getViews: () => [] },
      runtime: pageRuntime
    }
    root.clients = undefined

    let resolvePageReady: () => void = () => {}
    const pageReady = new Promise<void>((resolve) => {
      resolvePageReady = resolve
    })
    installSerialized({
      subscribe: () => null,
      onChange: () => {},
      whenReady: () => pageReady
    })

    pageRuntime.onMessage.addListener(() => false)
    const [pageReply] = pageOnMessage.emitAll({ kind: 'for-worker' }, { tab: makeTab(5) }, vi.fn())
    let pageSettled = false
    void Promise.resolve(pageReply).then(
      () => {
        pageSettled = true
      },
      () => {
        pageSettled = true
      }
    )
    resolvePageReady()
    await pageReady
    await flush()
    expect(pageSettled).toBe(false)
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
