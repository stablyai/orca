import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { RpcRequest } from '../rpc/core'
import { browserScreencastSubscriptionPageId } from '../browser/screencast/browser-screencast-subscription-id'

const BrowserCallParams = lazyZodSchema(() =>
  z.looseObject({
    page: z.string().optional(),
    subscriptionId: z.string().optional()
  })
)

/** Rewrite calls for locally rendered client-placed pages; their server cannot screencast them. */
export function localHostedBrowserPageRequest(
  request: RpcRequest,
  environmentId: string,
  hostsBrowserPage: (environmentId: string, browserPageId: string) => boolean
): RpcRequest | null {
  // tabCreate names a new page; the server owns placement.
  if (!request.method.startsWith('browser.') || request.method === 'browser.tabCreate') {
    return null
  }
  const parsed = BrowserCallParams.safeParse(request.params)
  if (!parsed.success) {
    return null
  }
  // Server workspace selectors cannot resolve here; page ids are stable.
  const { worktree: _serverSelector, ...params } = parsed.data
  const page =
    request.method === 'browser.screencast.unsubscribe' ||
    request.method === 'browser.screencast.ack'
      ? browserScreencastSubscriptionPageId(params.subscriptionId ?? '')
      : params.page || null
  if (page === null || !hostsBrowserPage(environmentId, page)) {
    return null
  }
  return { ...request, params }
}

// Calls that act only on the rendered page, which the machine rendering it serves best: the
// streamed view, input, navigation, find, zoom, dialogs and in-page picking. Anything else touches
// the WSL host's record of the page (close, show, profile, sound, site settings, ...) and goes to
// that host, which relays to this machine's render itself.
const RENDERED_PAGE_METHODS: ReadonlySet<string> = new Set([
  'browser.screencast',
  'browser.screencast.ack',
  'browser.screencast.unsubscribe',
  'browser.mouseClick',
  'browser.mouseDown',
  'browser.mouseMove',
  'browser.mouseUp',
  'browser.mouseWheel',
  'browser.keypress',
  'browser.keyboardInsertText',
  'browser.type',
  'browser.scroll',
  'browser.goto',
  'browser.back',
  'browser.forward',
  'browser.reload',
  'browser.stop',
  'browser.find',
  'browser.findInPage',
  'browser.stopFindInPage',
  'browser.zoom',
  'browser.dialogAccept',
  'browser.dialogDismiss',
  'browser.eval'
])

/** Whether a paired desktop's call to a page this machine renders for its WSL host is served here. */
export function isRenderedBrowserPageMethod(method: string): boolean {
  return RENDERED_PAGE_METHODS.has(method) || method.startsWith('browser.grab.')
}
