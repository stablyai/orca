type ApiObject = Record<string, unknown>
type ExtensionCallable = (...args: unknown[]) => unknown

export type BrowserExtensionActiveTabsSync = {
  /** Subscribes once and returns the current active tab ids synchronously when available, else null. */
  subscribe: () => number[] | null
  /** Invoked whenever main pushes active tab ids for this session, or null when the stream drops. */
  onChange: (handler: (tabIds: number[] | null) => void) => void
  /** Resolves once the initial snapshot arrives (or gives up). */
  whenReady?: () => Promise<void>
}

/**
 * Patches `sender.tab.active` (plus `highlighted`/`selected`) from Orca's authoritative tab model
 * on `runtime.onMessage`, `runtime.onMessageExternal`, `runtime.onConnect`, and
 * `runtime.onConnectExternal`. Installed after `installContentScriptRelayFilter` so Orca's relayed
 * messages never pass through here. Self-contained for `contextBridge.executeInMainWorld`.
 */
export function installBrowserExtensionSenderTabActive(
  activeTabs: BrowserExtensionActiveTabsSync
): void {
  const isObject = (value: unknown): value is ApiObject =>
    value !== null && typeof value === 'object'
  const isCallable = (value: unknown): value is ExtensionCallable => typeof value === 'function'
  const isPromiseLike = (value: unknown): value is PromiseLike<unknown> =>
    isObject(value) && isCallable(value.then)
  const root: { chrome?: unknown; browser?: unknown; clients?: unknown } = globalThis
  const chromeApi = root.chrome
  const runtime = isObject(chromeApi) ? chromeApi.runtime : null
  if (!isObject(runtime)) {
    return
  }

  const callNative = (target: ApiObject, name: string, ...args: unknown[]): unknown => {
    const method = target[name]
    return isCallable(method) ? method.apply(target, args) : undefined
  }

  let activeTabIds = new Set<number>()
  let hasSnapshot = false
  let readySettled = false
  let subscribed = false

  const applyActiveTabs = (tabIds: unknown): void => {
    if (tabIds === null) {
      activeTabIds = new Set()
      hasSnapshot = false
      return
    }
    if (!Array.isArray(tabIds)) {
      return
    }
    activeTabIds = new Set(tabIds.filter((id): id is number => typeof id === 'number'))
    hasSnapshot = true
    readySettled = true
  }

  activeTabs.onChange((tabIds) => {
    if (subscribed) {
      applyActiveTabs(tabIds)
    }
  })

  // Subscribe once per context; extension pages clean up via the frame-lifetime MessagePort.
  const ensureSubscribed = (): void => {
    if (subscribed) {
      return
    }
    subscribed = true
    const initial = activeTabs.subscribe()
    if (initial !== null) {
      applyActiveTabs(initial)
    }
  }

  const hasSenderTab = (
    sender: unknown
  ): sender is ApiObject & { tab: ApiObject & { id: number } } =>
    isObject(sender) && isObject(sender.tab) && typeof sender.tab.id === 'number'

  const patchSenderTab = (sender: unknown): unknown => {
    if (!hasSnapshot || !hasSenderTab(sender)) {
      return sender
    }
    const active = activeTabIds.has(sender.tab.id)
    if (
      sender.tab.active === active &&
      sender.tab.highlighted === active &&
      sender.tab.selected === active
    ) {
      return sender
    }
    return { ...sender, tab: { ...sender.tab, active, highlighted: active, selected: active } }
  }

  const patchPortSender = (port: unknown): void => {
    if (!hasSnapshot || !isObject(port) || !isObject(port.sender)) {
      return
    }
    const sender = port.sender
    const patched = patchSenderTab(sender)
    if (patched === sender) {
      return
    }
    try {
      port.sender = patched
    } catch {
      const tab = sender.tab
      if (isObject(tab) && typeof tab.id === 'number') {
        const active = activeTabIds.has(tab.id)
        try {
          Object.assign(tab, { active, highlighted: active, selected: active })
        } catch {
          // Immutable sender.tab: leave untouched.
        }
      }
    }
  }

  const wrapPerListener = (
    nativeEvent: ApiObject,
    buildWrapper: (callback: ExtensionCallable, isActive: () => boolean) => ExtensionCallable
  ): ApiObject => {
    const wrapped = new Map<ExtensionCallable, { listener: ExtensionCallable; active: boolean }>()
    return {
      addListener: (callback: unknown) => {
        if (!isCallable(callback) || wrapped.has(callback)) {
          return
        }
        ensureSubscribed()
        const entry = { listener: callback, active: true }
        entry.listener = buildWrapper(callback, () => entry.active)
        wrapped.set(callback, entry)
        callNative(nativeEvent, 'addListener', entry.listener)
      },
      removeListener: (callback: unknown) => {
        const entry = isCallable(callback) ? wrapped.get(callback) : undefined
        if (entry && isCallable(callback)) {
          entry.active = false
          wrapped.delete(callback)
          callNative(nativeEvent, 'removeListener', entry.listener)
        }
      },
      hasListener: (callback: unknown) => isCallable(callback) && wrapped.has(callback),
      hasListeners: () => wrapped.size > 0
    }
  }

  const hasOtherExtensionContexts = async (): Promise<boolean> => {
    try {
      const clients = root.clients
      if (isObject(clients) && isCallable(clients.matchAll)) {
        const list = await Promise.resolve(
          callNative(clients, 'matchAll', { type: 'window', includeUncontrolled: true })
        )
        return Array.isArray(list) && list.length > 0
      }
    } catch {
      return true
    }
    return true
  }

  const wrapMessageEvent = (nativeEvent: ApiObject): ApiObject => {
    let pendingBatch: {
      message: unknown
      rest: unknown[]
      entries: Map<ExtensionCallable, () => boolean>
    } | null = null

    return wrapPerListener(nativeEvent, (callback, isActive) => (message, ...rest) => {
      const [sender, respond] = rest
      // On cold wakeup, wait briefly for the initial active-tab snapshot so sender.tab.active is authoritative.
      if (!readySettled && activeTabs.whenReady && hasSenderTab(sender)) {
        if (
          pendingBatch !== null &&
          pendingBatch.rest[0] === sender &&
          pendingBatch.rest[1] === respond &&
          (isCallable(respond) || Object.is(pendingBatch.message, message)) &&
          !pendingBatch.entries.has(callback)
        ) {
          pendingBatch.entries.set(callback, isActive)
          return undefined
        }
        const batch = { message, rest, entries: new Map([[callback, isActive]]) }
        pendingBatch = batch
        queueMicrotask(() => {
          pendingBatch = pendingBatch === batch ? null : pendingBatch
        })
        const waitReady = activeTabs.whenReady
        return new Promise<unknown>((resolve, reject) => {
          let settled = false
          const settle = (ok: boolean, value: unknown): void => {
            if (!settled) {
              settled = true
              ;(ok ? resolve : reject)(value)
            }
          }
          void Promise.resolve()
            .then(() => waitReady())
            .catch(() => undefined)
            .then(() => {
              readySettled = true
              let keptOpen = false
              let syncTurnDone = false
              const trackedRespond: ExtensionCallable = (...args) => {
                if (!syncTurnDone || keptOpen) {
                  settle(true, args[0])
                }
              }
              const callRest = batch.rest.slice()
              callRest[0] = patchSenderTab(callRest[0])
              if (callRest.length >= 2 && isCallable(callRest[1])) {
                callRest[1] = trackedRespond
              }
              for (const [entry, entryActive] of batch.entries) {
                if (entryActive()) {
                  try {
                    const result = entry(batch.message, ...callRest)
                    if (result === true) {
                      keptOpen = true
                    } else if (isPromiseLike(result)) {
                      keptOpen = true
                      void Promise.resolve(result).then(
                        (value) => settle(true, value),
                        (error: unknown) => (settled ? console.error(error) : settle(false, error))
                      )
                    }
                  } catch (error) {
                    if (!settled) {
                      settle(false, error)
                    } else {
                      console.error(error)
                    }
                  }
                }
              }
              syncTurnDone = true
              if (!settled && !keptOpen) {
                // Settle ignored cold-start messages only when no other extension context can answer.
                void hasOtherExtensionContexts().then((other) => {
                  if (!other) {
                    settle(true, undefined)
                  }
                })
              }
            })
        })
      }
      const patchedSender = patchSenderTab(sender)
      return callback(message, ...(rest.length >= 1 ? [patchedSender, ...rest.slice(1)] : rest))
    })
  }

  const wrapConnectEvent = (nativeEvent: ApiObject): ApiObject =>
    wrapPerListener(nativeEvent, (callback) => (port, ...rest) => {
      if (hasSnapshot) {
        patchPortSender(port)
      } else if (
        !readySettled &&
        activeTabs.whenReady &&
        isObject(port) &&
        hasSenderTab(port.sender)
      ) {
        // Cannot delay onConnect without dropping queued port messages; patch for async port.onMessage reads.
        const waitReady = activeTabs.whenReady
        void Promise.resolve()
          .then(() => waitReady())
          .catch(() => undefined)
          .then(() => {
            readySettled = true
            patchPortSender(port)
          })
      }
      return callback(port, ...rest)
    })

  const wrappedEvents: [string, ApiObject][] = []
  for (const [name, wrap] of [
    ['onMessage', wrapMessageEvent],
    ['onMessageExternal', wrapMessageEvent],
    ['onConnect', wrapConnectEvent],
    ['onConnectExternal', wrapConnectEvent]
  ] as const) {
    const nativeEvent = runtime[name]
    if (isObject(nativeEvent) && isCallable(nativeEvent.addListener)) {
      wrappedEvents.push([name, wrap(nativeEvent)])
    }
  }

  const installed = new Set<object>()
  // Why `browser` too: it is a separate native global that WebExtension-style code reads first.
  for (const api of [chromeApi, root.browser]) {
    const target = isObject(api) ? api.runtime : null
    if (!isObject(target) || installed.has(target)) {
      continue
    }
    installed.add(target)
    for (const [eventName, event] of wrappedEvents) {
      try {
        Object.defineProperty(target, eventName, {
          value: event,
          configurable: true,
          enumerable: true,
          writable: true
        })
      } catch {
        // Frozen native object: leave it.
      }
    }
  }
}
