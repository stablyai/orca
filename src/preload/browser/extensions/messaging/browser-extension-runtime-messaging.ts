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
  const root: { chrome?: unknown; browser?: unknown } = globalThis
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

  const hasSenderTab = (sender: unknown): boolean =>
    isObject(sender) && isObject(sender.tab) && typeof sender.tab.id === 'number'

  const patchSenderTab = (sender: unknown): unknown => {
    if (
      !hasSnapshot ||
      !isObject(sender) ||
      !isObject(sender.tab) ||
      typeof sender.tab.id !== 'number'
    ) {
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
    buildWrapper: (callback: ExtensionCallable) => ExtensionCallable
  ): ApiObject => {
    const wrapped = new Map<ExtensionCallable, ExtensionCallable>()
    return {
      addListener: (callback: unknown) => {
        if (!isCallable(callback) || wrapped.has(callback)) {
          return
        }
        ensureSubscribed()
        const listener = buildWrapper(callback)
        wrapped.set(callback, listener)
        callNative(nativeEvent, 'addListener', listener)
      },
      removeListener: (callback: unknown) => {
        const listener = isCallable(callback) ? wrapped.get(callback) : undefined
        if (listener && isCallable(callback)) {
          wrapped.delete(callback)
          callNative(nativeEvent, 'removeListener', listener)
        }
      },
      hasListener: (callback: unknown) => isCallable(callback) && wrapped.has(callback),
      hasListeners: () => wrapped.size > 0
    }
  }

  const wrapMessageEvent = (nativeEvent: ApiObject): ApiObject =>
    wrapPerListener(nativeEvent, (callback) => (message, ...rest) => {
      const [sender, respond] = rest
      // On cold worker wakeup, wait briefly for line 1 of /api/events so sender.tab.active is authoritative.
      if (!readySettled && activeTabs.whenReady && hasSenderTab(sender)) {
        void activeTabs.whenReady().then(() => {
          readySettled = true
          const patchedSender = patchSenderTab(sender)
          let responded = false
          const trackedRespond: ExtensionCallable = (...args) => {
            responded = true
            return isCallable(respond) ? respond(...args) : undefined
          }
          const callRest =
            rest.length >= 2
              ? [patchedSender, isCallable(respond) ? trackedRespond : respond, ...rest.slice(2)]
              : rest.length === 1
                ? [patchedSender]
                : rest
          let result: unknown
          try {
            result = callback(message, ...callRest)
          } catch (error) {
            console.error(error)
            return
          }
          // Never call respond(undefined) when ignored/rejected: another extension context may answer.
          if (isPromiseLike(result)) {
            void Promise.resolve(result).then(
              (value) => {
                if (!responded && isCallable(respond)) {
                  responded = true
                  respond(value)
                }
              },
              (error: unknown) => {
                console.error(error)
              }
            )
          }
        })
        return true
      }
      const patchedSender = patchSenderTab(sender)
      return callback(message, ...(rest.length >= 1 ? [patchedSender, ...rest.slice(1)] : rest))
    })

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
        void activeTabs.whenReady().then(() => {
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
