import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { RpcRequest } from '../rpc/core'
import { browserScreencastSubscriptionPageId } from '../browser/screencast/browser-screencast-subscription-id'
import { noteRelayedHostedPageViewer } from './relayed-hosted-page-viewers'

const BrowserCallParams = lazyZodSchema(() =>
  z.looseObject({
    page: z.string().optional(),
    subscriptionId: z.string().optional()
  })
)

// Answers to what a page's stream raised: no page, only the id of the prompt, picker, print or
// copy. The process that raised it holds the id, and only an answer there can settle it.
const PAGE_ANSWER_ID_FIELD: ReadonlyMap<string, 'requestId' | 'printId' | 'copyId'> = new Map([
  ['browser.pagePromptAnswer', 'requestId'],
  ['browser.fileChooserAnswer', 'requestId'],
  ['browser.readPrintPdf', 'printId'],
  ['browser.releasePrintPdf', 'printId'],
  ['browser.downloadCopyStream', 'copyId'],
  ['browser.releaseDownloadCopy', 'copyId']
])

// Calls whose `files` the host staged in its own filesystem for the page to open.
const STAGED_FILE_METHODS: ReadonlySet<string> = new Set([
  'browser.dropFiles',
  'browser.fileChooserAnswer'
])

/** Why a call on a page this desktop renders is refused rather than run or relayed. */
export type HostedBrowserPageRefusal = { refused: { code: string; message: string } }

/** The paths this desktop opens for files a server staged, or why it won't open them. */
export type HostedBrowserStagedFiles = { files: string[] } | HostedBrowserPageRefusal

export type HostedBrowserPageRoute = {
  /** Whether this desktop renders the page itself as a client-placed page of that server. */
  hostsBrowserPage: (environmentId: string, browserPageId: string) => boolean
  /** Whether this desktop's own stream raised what a page-less answer names. */
  holdsPageAnswer?: (method: string, id: string) => boolean
  /** The paths this desktop opens for files the server staged; null leaves them as sent. */
  localStagedFilePaths?: (
    environmentId: string,
    files: readonly string[]
  ) => HostedBrowserStagedFiles | null
}

/** Rewrite calls for locally rendered client-placed pages; their server cannot screencast them. */
export function localHostedBrowserPageRequest(
  request: RpcRequest,
  environmentId: string,
  route: HostedBrowserPageRoute,
  /** The calling device: a screencast served here makes it the page's client. */
  pairedDeviceId?: string
): RpcRequest | HostedBrowserPageRefusal | null {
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
  const answerIdField = PAGE_ANSWER_ID_FIELD.get(request.method)
  if (answerIdField) {
    const id = params[answerIdField]
    if (typeof id !== 'string' || !route.holdsPageAnswer?.(request.method, id)) {
      return null
    }
  } else {
    const page =
      request.method === 'browser.screencast.unsubscribe' ||
      request.method === 'browser.screencast.ack'
        ? browserScreencastSubscriptionPageId(params.subscriptionId ?? '')
        : params.page || null
    if (page === null || !route.hostsBrowserPage(environmentId, page)) {
      return null
    }
    if (request.method === 'browser.screencast' && pairedDeviceId) {
      noteRelayedHostedPageViewer(pairedDeviceId, page)
    }
  }
  const { files } = params
  if (
    STAGED_FILE_METHODS.has(request.method) &&
    Array.isArray(files) &&
    files.every((file) => typeof file === 'string')
  ) {
    const local = route.localStagedFilePaths?.(environmentId, files)
    if (local) {
      return 'refused' in local ? local : { ...request, params: { ...params, files: local.files } }
    }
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
