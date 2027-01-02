import type { ContextBridge, IpcRenderer } from 'electron'
import {
  BROWSER_EXTENSION_ACTIVE_TABS_CHANNEL,
  BROWSER_EXTENSION_ACTIVE_TABS_EVENT,
  BROWSER_EXTENSION_ACTIVE_TABS_NAMESPACE,
  BROWSER_EXTENSION_EVENT_CHANNEL,
  BROWSER_EXTENSION_INVOKE_CHANNEL,
  CHROME_WEB_STORE_ORIGIN,
  FIRST_DISCARDED_BROWSER_TAB_ID
} from '#shared/browser/extensions/browser-extension-channels'
import { BROWSER_EXTENSION_API_SURFACE } from './browser/extensions/api/browser-extension-api-surface'
import {
  installBrowserExtensionApis,
  type BrowserExtensionInvokeReply,
  type BrowserExtensionMainWorldBridge
} from './browser/extensions/api/browser-extension-main-world'
import { installBrowserExtensionDocumentTargets } from './browser/extensions/documents/browser-extension-document-targets'
import { installBrowserExtensionActiveTabScripting } from './browser/extensions/documents/browser-extension-active-tab-scripting'
import { passesBrowserExtensionEventFilter } from './browser/extensions/api/browser-extension-event-filters'
import { installBrowserExtensionInertApis } from './browser/extensions/api/browser-extension-inert-apis'
import { installContentScriptRelayFilter } from './browser/extensions/messaging/browser-extension-content-script-relay'
import {
  installBrowserExtensionSenderTabActive,
  type BrowserExtensionActiveTabsSync
} from './browser/extensions/messaging/browser-extension-runtime-messaging'
import { installBrowserExtensionNativeMessaging } from './browser/extensions/messaging/browser-extension-native-messaging'
import { installBrowserExtensionFrameLifetime } from './browser/extensions/api/browser-extension-frame-lifetime'
import { installBrowserExtensionStorageRelay } from './browser/extensions/storage/browser-extension-storage-relay'
import {
  installBrowserExtensionStorageSync,
  PRELOAD_STORAGE_SYNC_CONSTANTS
} from './browser/extensions/storage/browser-extension-storage-sync'
import { installChromeWebStoreBridge } from './browser/extensions/web-store/browser-extension-web-store-bridge'

// Why: Electron runs offscreen documents without context isolation, where contextBridge throws;
// avoid loading ipcRenderer there at all.
if (process.contextIsolated) {
  const electron: { contextBridge: ContextBridge; ipcRenderer: IpcRenderer } = require('electron')
  const { contextBridge, ipcRenderer } = electron

  // Why frame-only: a service-worker preload crashes the renderer during GC (electron#52310);
  // workers get the same installer from Orca's worker shim. Pages stay on IPC because namespaces
  // need the calling frame (tabs.getCurrent, popout windows), which only IPC's senderFrame names.

  /** The frame's own location: one session preload runs in every page of the session. */
  function readContextHref(): string {
    try {
      if (typeof location !== 'undefined' && typeof location.href === 'string') {
        return location.href
      }
    } catch {
      // Fall through to the main world.
    }
    try {
      const href: unknown = contextBridge.executeInMainWorld({
        func: () => String(globalThis.location?.href ?? '')
      })
      return typeof href === 'string' ? href : ''
    } catch {
      return ''
    }
  }

  async function invoke(request: unknown): Promise<BrowserExtensionInvokeReply> {
    try {
      const reply: BrowserExtensionInvokeReply = await ipcRenderer.invoke(
        BROWSER_EXTENSION_INVOKE_CHANNEL,
        request,
        navigator.userActivation.isActive
      )
      return reply
    } catch {
      return { ok: false, error: 'Orca could not handle this extension call' }
    }
  }

  function installExtensionContextApis(): void {
    installBrowserExtensionFrameLifetime(ipcRenderer)
    const dispatchers: ((namespace: string, event: string, args: unknown[]) => void)[] = []
    const activeTabsListeners: ((tabIds: number[] | null) => void)[] = []
    let receivedActiveTabsPush = false
    let activeTabsReady: Promise<void> | null = null
    let resolveActiveTabsReady: () => void = () => {}
    const notifyActiveTabs = (ids: number[]): void => {
      for (const listener of activeTabsListeners) {
        listener(ids)
      }
      resolveActiveTabsReady()
    }
    ipcRenderer.on(BROWSER_EXTENSION_EVENT_CHANNEL, (_event, payload: unknown) => {
      if (
        payload &&
        typeof payload === 'object' &&
        'namespace' in payload &&
        'event' in payload &&
        'args' in payload
      ) {
        const { namespace, event, args } = payload
        if (typeof namespace === 'string' && typeof event === 'string' && Array.isArray(args)) {
          if (
            namespace === BROWSER_EXTENSION_ACTIVE_TABS_NAMESPACE &&
            event === BROWSER_EXTENSION_ACTIVE_TABS_EVENT
          ) {
            const raw = args[0]
            if (Array.isArray(raw)) {
              receivedActiveTabsPush = true
              notifyActiveTabs(raw.filter((id): id is number => typeof id === 'number'))
            }
            return
          }
          for (const dispatch of dispatchers) {
            dispatch(namespace, event, args)
          }
        }
      }
    })
    const activeTabsSync: BrowserExtensionActiveTabsSync = {
      subscribe: () => {
        if (!activeTabsReady) {
          activeTabsReady = new Promise<void>((resolve) => {
            resolveActiveTabsReady = resolve
          })
          void ipcRenderer
            .invoke(BROWSER_EXTENSION_ACTIVE_TABS_CHANNEL)
            .then((result: unknown) => {
              if (!receivedActiveTabsPush && Array.isArray(result)) {
                notifyActiveTabs(result.filter((id): id is number => typeof id === 'number'))
              } else {
                resolveActiveTabsReady()
              }
            })
            .catch(() => {
              resolveActiveTabsReady()
            })
        }
        return null
      },
      onChange: (handler) => {
        activeTabsListeners.push(handler)
      },
      whenReady: () => {
        if (!activeTabsReady) {
          return Promise.resolve()
        }
        return new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 500)
          void activeTabsReady?.then(() => {
            clearTimeout(timer)
            resolve()
          })
        })
      }
    }
    const bridge: BrowserExtensionMainWorldBridge = {
      call: (namespace, method, args) => invoke({ type: 'call', namespace, method, args }),
      listen: (namespace, event, active, filters) => {
        void invoke({ type: 'listen', namespace, event, active, filters })
      },
      onEvent: (handler) => {
        dispatchers.push(handler)
      },
      passesFilter: passesBrowserExtensionEventFilter
    }
    contextBridge.executeInMainWorld({
      func: installBrowserExtensionApis,
      args: [bridge, BROWSER_EXTENSION_API_SURFACE]
    })
    contextBridge.executeInMainWorld({
      func: installBrowserExtensionStorageRelay,
      args: [bridge, 'page']
    })
    contextBridge.executeInMainWorld({
      func: installBrowserExtensionStorageSync,
      args: [bridge, PRELOAD_STORAGE_SYNC_CONSTANTS]
    })
    contextBridge.executeInMainWorld({
      func: installBrowserExtensionNativeMessaging,
      args: [bridge, 'page']
    })
    contextBridge.executeInMainWorld({
      func: installBrowserExtensionDocumentTargets,
      args: [bridge, FIRST_DISCARDED_BROWSER_TAB_ID]
    })
    contextBridge.executeInMainWorld({
      func: installBrowserExtensionActiveTabScripting,
      args: [bridge, FIRST_DISCARDED_BROWSER_TAB_ID]
    })
    // Pages only hide content scripts' relayed sync calls; the worker answers them.
    contextBridge.executeInMainWorld({ func: installContentScriptRelayFilter, args: [] })
    contextBridge.executeInMainWorld({
      func: installBrowserExtensionSenderTabActive,
      args: [activeTabsSync]
    })
    contextBridge.executeInMainWorld({ func: installBrowserExtensionInertApis, args: ['page'] })
  }

  function readOrigin(href: string): string | null {
    try {
      return new URL(href).origin
    } catch {
      return null
    }
  }

  const href = readContextHref()
  if (href.startsWith('chrome-extension://')) {
    // A document marker survives Chromium reusing an existing extension renderer process.
    // Why origin: a manifest sandbox page keeps its extension URL but runs with an opaque origin.
    if (!href.endsWith('/manifest.json?orca-native-page=1') && globalThis.origin !== 'null') {
      installExtensionContextApis()
    }
  } else if (process.isMainFrame && readOrigin(href) === CHROME_WEB_STORE_ORIGIN) {
    installChromeWebStoreBridge()
  }
}
