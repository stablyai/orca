import type {
  BrowserPopoutIntent,
  BrowserPopoutIntentMessage,
  BrowserPopoutOpenChange,
  BrowserPopoutSnapshot,
  BrowserPopoutStateRequest
} from '../../../shared/browser/popout/browser-page-popout'

export type BrowserPopoutApi = {
  /** Main renderer: open, or focus, the page's popout window. */
  open: (pageId: string) => Promise<boolean>
  /** Main renderer: close a page's popout. Popout renderer: close itself. */
  close: (pageId?: string) => Promise<void>
  /** Main renderer: snapshot the page's back/forward history before its guest is disposed. */
  prepareHandoff: (pageId: string) => Promise<void>
  publishState: (snapshot: BrowserPopoutSnapshot) => Promise<void>
  onStateRequested: (callback: (request: BrowserPopoutStateRequest) => void) => () => void
  onIntent: (callback: (message: BrowserPopoutIntentMessage) => void) => () => void
  onOpenChanged: (callback: (change: BrowserPopoutOpenChange) => void) => () => void
  requestState: () => Promise<void>
  onState: (callback: (snapshot: BrowserPopoutSnapshot) => void) => () => void
  sendIntent: (intent: BrowserPopoutIntent) => Promise<void>
}
