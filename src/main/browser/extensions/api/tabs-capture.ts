import { captureOffscreenPage } from '../../backends/offscreen-page-viewport-capture-gate'
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { browserManager } from '../../guest-lifecycle/manager/browser-manager'
import { consumeBrowserExtensionCaptureQuota } from '../api-runtime/browser-extension-capture-quota'
import { parseChromeExtensionUrl } from '#shared/browser/extensions/browser-extension-url'
import {
  hasBrowserExtensionActiveTab,
  isRestrictedChromeWebStoreUrl
} from '../permissions/browser-extension-active-tab'
import {
  BrowserExtensionApiError,
  defineBrowserExtensionMethod,
  type BrowserExtensionCaller
} from '../api-runtime/browser-extension-namespace-registry'
import {
  listBrowserExtensionTabs,
  resolveCallerWindowId
} from '../tabs-and-windows/browser-extension-tab-model'
import {
  WINDOW_ID_CURRENT,
  getBrowserExtensionWindow
} from '../tabs-and-windows/browser-extension-window-model'
import { browserExtensionHostPatternsInSession } from '../permissions/browser-extension-session-permissions'

// Chrome's default JPEG quality for tabs.captureVisibleTab.
const DEFAULT_JPEG_QUALITY = 90

const imageDetailsSchema = lazyZodSchema(() =>
  z
    .object({ format: z.enum(['jpeg', 'png']), quality: z.number().int().min(0).max(100) })
    .partial()
    .loose()
)

type ImageDetails = z.infer<typeof imageDetailsSchema>

const INTERNAL_BROWSER_SCHEME = /^(?:devtools|chrome-untrusted|orca-extension-api):/i

function unwrapRestrictedTargetUrl(rawUrl: string): string {
  let current = rawUrl.trim()
  while (true) {
    if (/^view-source:/i.test(current)) {
      current = current.slice('view-source:'.length).trim()
      continue
    }
    if (/^blob:/i.test(current)) {
      const inner = current.slice('blob:'.length).trim()
      if (inner && inner !== 'null' && !inner.startsWith('null/')) {
        current = inner
        continue
      }
    }
    return current
  }
}

/** Chrome's rule: `<all_urls>` or an activeTab grant for the tab, never another extension's page, internal URL, file://, or the store. */
export function captureVisibleTabDenial(
  extensionId: string,
  hostPatterns: readonly string[],
  hasActiveTab: boolean,
  url: string
): string | null {
  if (!hasActiveTab && !hostPatterns.includes('<all_urls>')) {
    return "Either the '<all_urls>' or 'activeTab' permission is required."
  }
  const target = unwrapRestrictedTargetUrl(url)
  if (/^chrome:/i.test(target)) {
    return 'Cannot access a chrome:// URL'
  }
  if (INTERNAL_BROWSER_SCHEME.test(target)) {
    return 'Cannot access contents of the page. Extension manifest must request permission to access the respective host.'
  }
  if (/^chrome-extension:/i.test(target)) {
    const extensionPage = parseChromeExtensionUrl(target)
    if (!extensionPage || extensionPage.extensionId !== extensionId) {
      return 'Cannot access a chrome-extension:// URL of different extension'
    }
  }
  if (/^file:/i.test(target)) {
    return 'Cannot capture a file:// page without file access.'
  }
  if (isRestrictedChromeWebStoreUrl(target)) {
    return 'The extensions gallery cannot be scripted.'
  }
  return null
}

function encodeCapturedTab(image: Electron.NativeImage, details: ImageDetails): string {
  if (details.format === 'png') {
    return `data:image/png;base64,${image.toPNG().toString('base64')}`
  }
  const quality = details.quality ?? DEFAULT_JPEG_QUALITY
  return `data:image/jpeg;base64,${image.toJPEG(quality).toString('base64')}`
}

async function captureVisibleTab(
  caller: BrowserExtensionCaller,
  windowId: number | null | undefined,
  details: ImageDetails
): Promise<string> {
  const resolvedId =
    windowId == null || windowId === WINDOW_ID_CURRENT ? resolveCallerWindowId(caller) : windowId
  if (resolvedId === null || !getBrowserExtensionWindow(resolvedId, caller.session)) {
    throw new BrowserExtensionApiError(`No window with id: ${windowId ?? WINDOW_ID_CURRENT}.`)
  }
  const tab = listBrowserExtensionTabs(caller.session).find(
    (entry) => entry.windowId === resolvedId && entry.active
  )
  if (!tab) {
    throw new BrowserExtensionApiError('No active web contents to capture')
  }
  const readDenial = (): string | null =>
    captureVisibleTabDenial(
      caller.extension.id,
      browserExtensionHostPatternsInSession(caller.extension, caller.session),
      hasBrowserExtensionActiveTab(caller.extension.id, tab.contents.id),
      tab.contents.getURL()
    )
  const denial = readDenial()
  if (denial) {
    throw new BrowserExtensionApiError(denial)
  }
  consumeBrowserExtensionCaptureQuota(caller)
  const releasePaint = browserManager.paintHolds.holdPaintForCapture(tab.contents.id)
  let image: Electron.NativeImage
  try {
    // A server page can navigate while its capture waits on a viewport change; judge the page it captures.
    image = await captureOffscreenPage(tab.contents, () => {
      const denialAtCapture = readDenial()
      return denialAtCapture
        ? Promise.reject(new BrowserExtensionApiError(denialAtCapture))
        : tab.contents.capturePage()
    })
  } finally {
    releasePaint()
  }
  if (image.isEmpty()) {
    throw new BrowserExtensionApiError(
      'Internal error while trying to capture visible region of the current tab'
    )
  }
  return encodeCapturedTab(image, details)
}

/** tabs.captureVisibleTab(windowId?, options?): the active tab of the window, as a data URL. */
export const captureVisibleTabMethod = defineBrowserExtensionMethod(
  lazyZodSchema(() =>
    z.tuple([
      z.union([z.number().int(), imageDetailsSchema]).nullable().optional(),
      imageDetailsSchema.nullable().optional()
    ])
  ),
  (caller, first, second) =>
    typeof first === 'object' && first !== null
      ? captureVisibleTab(caller, null, first)
      : captureVisibleTab(caller, first, second ?? {})
)
