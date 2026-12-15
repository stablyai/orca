import type { BrowserClientPageRendererIdentity as RendererPageIdentity } from '../../../../../../shared/browser/client-hosting/browser-client-page-renderer-protocol'
import { observeBrowserClientPageBootstrap } from './browser-client-page-bootstrap-readiness'
import { takeFreedBrowserClientPageRevision } from './browser-client-page-freed-pages'
import {
  createBrowserClientPageLoadCommitHandler,
  retainBrowserClientPagePaint
} from './browser-client-page-paint-retention'
import {
  createBrowserClientPageRetainedHost,
  createBrowserClientPageWebview
} from './browser-client-page-retained-elements'
import {
  nextBrowserClientPageUsedOrder,
  type BrowserClientRetainedRendererPage as RetainedPage
} from './browser-client-page-retained-state'
import { enrolRetainedHostDragPassthrough } from './browser-client-page-visible-attachment'

export function createBrowserClientRetainedPage(args: {
  document: Document
  createWebview?: () => Electron.WebviewTag
  identity: RendererPageIdentity
  key: string
  attachTimeoutMs: number
  onAttached: (page: RetainedPage) => void
  onReady: (page: RetainedPage) => void
  onTimeout: (page: RetainedPage) => void
  onDestroyed: (page: RetainedPage) => void
  onRendererGone: (page: RetainedPage) => void
}): RetainedPage {
  const host = createBrowserClientPageRetainedHost(args.document, args.identity.browserPageId)
  const webview = createBrowserClientPageWebview({
    createWebview: args.createWebview,
    document: args.document,
    identity: args.identity
  })

  let resolveMount!: RetainedPage['resolveMount']
  let rejectMount!: RetainedPage['rejectMount']
  const mount = new Promise<{ webContentsId: number }>((resolve, reject) => {
    resolveMount = resolve
    rejectMount = reject
  })
  const page: RetainedPage = {
    key: args.key,
    identity: args.identity,
    host,
    webview,
    status: 'attaching',
    webContentsId: null,
    metadataRevision: takeFreedBrowserClientPageRevision(args.key),
    attachmentObserved: false,
    lastUsedOrder: nextBrowserClientPageUsedOrder(),
    visibleAttachment: null,
    mount,
    resolveMount,
    rejectMount,
    attachTimer: setTimeout(() => args.onTimeout(page), args.attachTimeoutMs),
    onAttached: () => args.onAttached(page),
    releasePreparation: () => {},
    onDestroyed: () => args.onDestroyed(page),
    onRendererGone: () => args.onRendererGone(page),
    onLoadCommit: () => {},
    releaseDragPassthroughSurface: () => {},
    releasePaintRetention: () => {}
  }
  page.releasePreparation = observeBrowserClientPageBootstrap(
    webview,
    () => page.status === 'attaching',
    () => args.onReady(page)
  )
  page.onLoadCommit = createBrowserClientPageLoadCommitHandler(page)
  page.releaseDragPassthroughSurface = enrolRetainedHostDragPassthrough(page)
  page.releasePaintRetention = retainBrowserClientPagePaint(page)
  webview.addEventListener('did-attach', page.onAttached)
  webview.addEventListener('destroyed', page.onDestroyed)
  webview.addEventListener('render-process-gone', page.onRendererGone)
  webview.addEventListener('load-commit', page.onLoadCommit)
  host.appendChild(webview)
  return page
}
