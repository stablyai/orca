/// <reference types="chrome" />
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import {
  BrowserExtensionApiError,
  defineBrowserExtensionMethod,
  registerBrowserExtensionNamespace,
  type BrowserExtensionCaller
} from '../api-runtime/browser-extension-namespace-registry'
import {
  describeBrowserExtensionTab,
  listBrowserExtensionTabs,
  requireCallerWindow
} from '../tabs-and-windows/browser-extension-tab-model'
import {
  describeBrowserExtensionDiscardedTab,
  listBrowserExtensionDiscardedTabs
} from '../tabs-and-windows/browser-extension-discarded-tab-model'
import {
  WINDOW_ID_CURRENT,
  createBrowserExtensionPopout,
  describeBrowserExtensionWindow,
  getLastFocusedBrowserExtensionWindowId,
  listBrowserExtensionWindows,
  presentBrowserExtensionWindow,
  type BrowserExtensionWindowEntry
} from '../tabs-and-windows/browser-extension-window-model'
import { requireOpenableUrl } from '../tabs-and-windows/browser-extension-requested-navigation'
import { findBrowserExtensionCallerAgentPage } from '../tabs-and-windows/browser-extension-agent-caller'

const windowIdSchema = lazyZodSchema(() => z.number().int())
const queryOptionsSchema = lazyZodSchema(() =>
  z
    .object({ populate: z.boolean(), windowTypes: z.array(z.string()) })
    .partial()
    .loose()
)
const windowStateSchema = lazyZodSchema(() =>
  z.enum(['normal', 'minimized', 'maximized', 'fullscreen'])
)
const createDataSchema = lazyZodSchema(() =>
  z
    .object({
      url: z.union([z.string(), z.array(z.string())]),
      tabId: z.number().int(),
      left: z.number().int(),
      top: z.number().int(),
      width: z.number().int().positive(),
      height: z.number().int().positive(),
      focused: z.boolean(),
      incognito: z.boolean(),
      type: z.enum(['normal', 'popup', 'panel']),
      state: windowStateSchema,
      setSelfAsOpener: z.boolean()
    })
    .partial()
    .loose()
)
const updateInfoSchema = lazyZodSchema(() =>
  z
    .object({
      left: z.number().int(),
      top: z.number().int(),
      width: z.number().int().positive(),
      height: z.number().int().positive(),
      focused: z.boolean(),
      drawAttention: z.boolean(),
      state: windowStateSchema
    })
    .partial()
    .loose()
)

type QueryOptions = z.infer<typeof queryOptionsSchema>

function describe(
  caller: BrowserExtensionCaller,
  entry: BrowserExtensionWindowEntry,
  options: QueryOptions | undefined
): chrome.windows.Window {
  if (!options?.populate) {
    return describeBrowserExtensionWindow(entry)
  }
  const loaded = listBrowserExtensionTabs(caller.session)
    .filter((tab) => tab.windowId === entry.window.id)
    .map((tab) => describeBrowserExtensionTab(caller.extension, tab))
  const discarded = entry.isMain
    ? listBrowserExtensionDiscardedTabs(caller.session)
        .filter((tab) => tab.windowId === entry.window.id)
        .map((tab) => describeBrowserExtensionDiscardedTab(caller.extension, tab))
    : []
  return describeBrowserExtensionWindow(
    entry,
    [...loaded, ...discarded].sort((a, b) => a.index - b.index)
  )
}

function applyWindowState(
  window: Electron.BrowserWindow,
  state: z.infer<typeof updateInfoSchema>['state']
): void {
  if (state === 'minimized') {
    window.minimize()
  } else if (state === 'maximized') {
    window.maximize()
  } else if (state === 'fullscreen') {
    window.setFullScreen(true)
  } else if (state === 'normal') {
    window.setFullScreen(false)
    window.unmaximize()
    window.restore()
  }
}

function applyWindowUpdate(
  entry: BrowserExtensionWindowEntry,
  info: z.infer<typeof updateInfoSchema>,
  byAgent: boolean
): void {
  const { window } = entry
  // Why: extensions may focus Orca's main window but never move, resize or minimize it.
  if (!entry.isMain) {
    // Why not for an agent: restoring, maximizing or fullscreen can show or raise the window.
    if (!byAgent || info.state === 'minimized') {
      applyWindowState(window, info.state)
    }
    if (
      info.left !== undefined ||
      info.top !== undefined ||
      info.width !== undefined ||
      info.height !== undefined
    ) {
      const bounds = window.getBounds()
      window.setBounds({
        x: info.left ?? bounds.x,
        y: info.top ?? bounds.y,
        width: info.width ?? bounds.width,
        height: info.height ?? bounds.height
      })
    }
  }
  if (info.drawAttention !== undefined) {
    window.flashFrame(info.drawAttention)
  }
  if (info.focused && !byAgent) {
    presentBrowserExtensionWindow(window, 'focused')
  }
}

export function registerWindowsNamespace(): void {
  registerBrowserExtensionNamespace('windows', {
    methods: {
      getAll: defineBrowserExtensionMethod(
        z.tuple([queryOptionsSchema.optional()]),
        (caller, options) =>
          listBrowserExtensionWindows(caller.session, options?.windowTypes).map((entry) =>
            describe(caller, entry, options)
          )
      ),
      get: defineBrowserExtensionMethod(
        z.tuple([windowIdSchema, queryOptionsSchema.optional()]),
        (caller, windowId, options) => {
          const entry = requireCallerWindow(caller, windowId)
          const types = options?.windowTypes
          if (windowId !== WINDOW_ID_CURRENT && types?.length && !types.includes(entry.type)) {
            throw new BrowserExtensionApiError(`No window with id: ${windowId}.`)
          }
          return describe(caller, entry, options)
        }
      ),
      getCurrent: defineBrowserExtensionMethod(
        z.tuple([queryOptionsSchema.optional()]),
        (caller, options) =>
          describe(caller, requireCallerWindow(caller, WINDOW_ID_CURRENT), options)
      ),
      getLastFocused: defineBrowserExtensionMethod(
        z.tuple([queryOptionsSchema.optional()]),
        (caller, options) => {
          const windowId = getLastFocusedBrowserExtensionWindowId(
            caller.session,
            options?.windowTypes
          )
          if (windowId === null) {
            throw new BrowserExtensionApiError('No last-focused window')
          }
          return describe(caller, requireCallerWindow(caller, windowId), options)
        }
      ),
      create: defineBrowserExtensionMethod(
        z.tuple([createDataSchema.optional()]),
        (caller, data) => {
          if (data?.incognito) {
            throw new BrowserExtensionApiError('Incognito windows are not supported')
          }
          if (data?.tabId !== undefined) {
            throw new BrowserExtensionApiError('Moving a tab into a new window is not supported')
          }
          const rawUrl = Array.isArray(data?.url) ? data.url[0] : data?.url
          const window = createBrowserExtensionPopout(caller.session, {
            url: requireOpenableUrl(caller, rawUrl, caller.session),
            type: data?.type === 'normal' ? 'normal' : 'popup',
            left: data?.left,
            top: data?.top,
            width: data?.width,
            height: data?.height,
            presentation: findBrowserExtensionCallerAgentPage(caller)
              ? 'whenAppActive'
              : data?.focused === false
                ? 'unfocused'
                : 'focused',
            state: data?.state
          })
          return describe(caller, requireCallerWindow(caller, window.id), { populate: true })
        }
      ),
      update: defineBrowserExtensionMethod(
        z.tuple([windowIdSchema, updateInfoSchema]),
        (caller, windowId, info) => {
          const entry = requireCallerWindow(caller, windowId)
          applyWindowUpdate(entry, info, findBrowserExtensionCallerAgentPage(caller) !== null)
          return describe(caller, entry, undefined)
        }
      ),
      remove: defineBrowserExtensionMethod(z.tuple([windowIdSchema]), (caller, windowId) => {
        const entry = requireCallerWindow(caller, windowId)
        if (entry.isMain) {
          throw new BrowserExtensionApiError("Extensions cannot close Orca's main window")
        }
        entry.window.close()
      })
    },
    events: ['onCreated', 'onRemoved', 'onFocusChanged', 'onBoundsChanged']
  })
}
