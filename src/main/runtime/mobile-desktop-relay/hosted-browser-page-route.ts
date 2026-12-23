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

// The WSL host's record of a page: which tabs exist, which is shown, and their profiles. Only the
// host can change or answer these, and it relays to this machine's render itself. Every other page
// call acts on the render (stream, input, navigation, sound, site display, dialogs, ...), which
// only this machine has, so it is served here as it is for a phone.
const PAGE_RECORD_METHODS: ReadonlySet<string> = new Set([
  'browser.tabCreate',
  'browser.tabClose',
  'browser.tabShow',
  'browser.tabSwitch',
  'browser.tabCurrent',
  'browser.tabList',
  'browser.tabAnnotations',
  'browser.tabSetProfile',
  'browser.tabProfileClone',
  'browser.tabProfileShow',
  // Settles the host's own record of a page waiting to initialize.
  'browser.clientPage.initializationAction'
])

/** Whether a paired desktop's call to a page this machine renders for its WSL host is served here. */
export function isRenderedBrowserPageMethod(method: string): boolean {
  return !PAGE_RECORD_METHODS.has(method)
}
