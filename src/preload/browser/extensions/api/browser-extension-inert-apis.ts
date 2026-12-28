export type BrowserExtensionInertApiContext = 'page' | 'worker' | 'content-script'

type ApiObject = Record<string, unknown>
type ExtensionCallable = (...args: unknown[]) => unknown

/**
 * Chrome APIs whose answer in Orca is fixed: no enterprise policy, incognito, omnibox or font
 * settings. Extensions touch them at startup, so each gets Chrome's shape and an empty or no-op
 * result here, with no round trip to main. Existing members win.
 *
 * Self-contained for the same reason as installBrowserExtensionApis: pages serialize it.
 */
export function installBrowserExtensionInertApis(context: BrowserExtensionInertApiContext): void {
  const isObject = (value: unknown): value is ApiObject =>
    value !== null && typeof value === 'object'
  const isCallable = (value: unknown): value is ExtensionCallable => typeof value === 'function'
  const root: { chrome?: unknown; browser?: unknown } = globalThis
  const chromeApi = root.chrome
  if (!isObject(chromeApi)) {
    return
  }
  const apis =
    isObject(root.browser) && root.browser !== chromeApi ? [chromeApi, root.browser] : [chromeApi]
  const readManifest = (): ApiObject => {
    try {
      const runtime = chromeApi.runtime
      const getManifest = isObject(runtime) ? runtime.getManifest : null
      const manifest: unknown = isCallable(getManifest) ? getManifest.call(runtime) : null
      return isObject(manifest) ? manifest : {}
    } catch {
      return {}
    }
  }
  const manifest = readManifest()
  const permissions = [manifest.permissions, manifest.optional_permissions].flatMap((list) =>
    Array.isArray(list) ? list : []
  )
  const define = (target: ApiObject, key: string, value: unknown): void => {
    try {
      Object.defineProperty(target, key, {
        value,
        configurable: true,
        enumerable: true,
        writable: true
      })
    } catch {
      // Frozen native object: leave it.
    }
  }
  /** Chrome style: a trailing callback gets the result later; otherwise a promise. */
  const answer =
    (result: () => unknown) =>
    (...args: unknown[]): unknown => {
      const last = args.findLast((arg) => arg !== undefined)
      const value = result()
      if (isCallable(last)) {
        void Promise.resolve().then(() => last(value))
        return undefined
      }
      return Promise.resolve(value)
    }
  const inertEvent = (): ApiObject => {
    const listeners = new Set<unknown>()
    return {
      addListener: (callback: unknown) => {
        listeners.add(callback)
      },
      removeListener: (callback: unknown) => {
        listeners.delete(callback)
      },
      hasListener: (callback: unknown) => listeners.has(callback),
      hasListeners: () => listeners.size > 0
    }
  }
  /** Adds the members `namespace` lacks on chrome and browser, creating it if missing. */
  const install = (namespace: string, members: ApiObject): void => {
    for (const api of apis) {
      const existing = api[namespace]
      const target = isObject(existing) ? existing : {}
      if (target !== existing) {
        define(api, namespace, target)
      }
      for (const [key, value] of Object.entries(members)) {
        if (!(key in target)) {
          define(target, key, value)
        }
      }
    }
  }

  if (context !== 'worker') {
    // Why open roots only: an isolated world cannot see a closed root the page attached.
    install('dom', {
      openOrClosedShadowRoot: (element: unknown) =>
        isObject(element) && isObject(element.shadowRoot) ? element.shadowRoot : null
    })
  }
  if (context === 'content-script') {
    install('extension', { inIncognitoContext: false })
    return
  }
  if (context === 'page') {
    // Why []: Orca cannot hand one extension page another's window; Chrome has none in workers.
    install('extension', { getViews: () => [] })
  }
  install('runtime', { onPerformanceWarning: inertEvent() })
  install('permissions', {
    addHostAccessRequest: answer(() => undefined),
    removeHostAccessRequest: answer(() => undefined)
  })
  if ('omnibox' in manifest) {
    install('omnibox', {
      setDefaultSuggestion: answer(() => undefined),
      onInputStarted: inertEvent(),
      onInputChanged: inertEvent(),
      onInputEntered: inertEvent(),
      onInputCancelled: inertEvent(),
      onDeleteSuggestion: inertEvent(),
      OnInputEnteredDisposition: {
        CURRENT_TAB: 'currentTab',
        NEW_FOREGROUND_TAB: 'newForegroundTab',
        NEW_BACKGROUND_TAB: 'newBackgroundTab'
      }
    })
  }
  if (permissions.includes('fontSettings')) {
    // Why generic families: listing installed fonts needs a user gesture (queryLocalFonts).
    const generic = ['serif', 'sans-serif', 'monospace', 'cursive', 'fantasy', 'system-ui']
    install('fontSettings', {
      getFontList: answer(() => generic.map((fontId) => ({ fontId, displayName: fontId }))),
      getFont: answer(() => ({ fontId: '', levelOfControl: 'not_controllable' })),
      setFont: answer(() => undefined),
      clearFont: answer(() => undefined),
      onFontChanged: inertEvent()
    })
  }
}
