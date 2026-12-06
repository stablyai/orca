import { getRuntimeDesktopSurface } from '../../construction/runtime-desktop-surface'
import { captureActiveRpcCall } from '../../rpc/callers/active-call'
import { retainBrowserMemoryPageForAgent } from '../../../browser/guest-lifecycle/browser-page-memory'
import type { RuntimeBrowserCommandHost } from '../commands/browser-command-contracts'
import { BrowserError } from '../../../browser/browser-error'
import { browserManager } from '../../../browser/guest-lifecycle/manager/browser-manager'
import {
  expectBrowserPageDrive,
  forgetExpectedBrowserPageDrive,
  isBrowserPageDriveExpected,
  settleExpectedBrowserPageDrive
} from '../../../browser/guest-lifecycle/prompts/browser-page-drive-expectations'
import type { BrowserTabSplitDirection } from '../../../../shared/browser/workspaces/browser-tab-split-direction'
import {
  BROWSER_TAB_CREATE_UNCONFIRMED,
  type BrowserTabCreateRequest
} from '../../../../shared/browser/workspaces/browser-tab-create-request'
import { closeBrowserTabInRenderer } from './browser-tab-renderer-close'

// Covers placement probe (15s) + browser.tabCreate (15s) + snapshot refresh (15s) + materialization (8s).
const CLIENT_HOSTED_TAB_CREATE_TIMEOUT_MS = 60_000
const TAB_CREATE_TIMEOUT_MESSAGE = 'Tab creation timed out'

/** A page this window registered: its guest, or the browser workspace it belongs to. */
function isOpenBrowserPage(browserPageId: string): boolean {
  return (
    browserManager.getGuestWebContentsId(browserPageId) !== null ||
    browserManager.getWorkspaceIdForPage(browserPageId) !== null
  )
}

/** The renderer answered that it opened no tab; a timeout is not this, as the tab may still open. */
class BrowserTabCreateRefusedError extends Error {}

/**
 * Opens a tab whose guest registers marked as driven, under the id the caller asked for or a new
 * one. Refuses when too many driven tabs are still opening rather than open one unmarked.
 */
export async function createDrivenBrowserTabInRenderer(
  ...args: Parameters<typeof createBrowserTabInRenderer>
): Promise<{ browserPageId: string }> {
  const [host, url, worktreeId, profileId, sessionPartition, activate, requestedPageId, ...rest] =
    args
  const windowId = host.getAuthoritativeWindowId()
  // Checked in the turn the request is sent, so a window already gone holds no id.
  if (!getRuntimeDesktopSurface().hasLiveRenderer(windowId)) {
    throw new Error('renderer_unavailable')
  }
  // A page already open under this id is another's: a timed-out create's cancel would close it.
  if (requestedPageId !== undefined && isOpenBrowserPage(requestedPageId)) {
    throw new BrowserError('invalid_argument', `Browser page ${requestedPageId} already exists`)
  }
  // A second create under an id still opening would share the first's mark, and either one's
  // refusal or cancel would free it while the other's tab may still open.
  if (requestedPageId !== undefined && isBrowserPageDriveExpected(requestedPageId)) {
    throw new BrowserError(
      'browser_error',
      'A tab is still opening under this page id. Retry shortly.'
    )
  }
  const expectedPageId = expectBrowserPageDrive(
    { agentOpened: true, cdpProxy: false },
    requestedPageId
  )
  if (!expectedPageId) {
    throw new BrowserError(
      'browser_error',
      'Too many browser tabs are still opening. Retry shortly.'
    )
  }
  try {
    const created = await createBrowserTabInRenderer(
      { getAuthoritativeWindowId: () => windowId },
      url,
      worktreeId,
      profileId,
      sessionPartition,
      activate,
      expectedPageId,
      ...rest
    )
    settleExpectedBrowserPageDrive(expectedPageId)
    return created
  } catch (error) {
    if (error instanceof BrowserTabCreateRefusedError) {
      forgetExpectedBrowserPageDrive(expectedPageId)
    } else if (error instanceof Error && error.message === TAB_CREATE_TIMEOUT_MESSAGE) {
      void cancelUnsettledBrowserTab(windowId, expectedPageId)
    }
    // A renderer that went away may restore the tab as it reloads, and an unconfirmed open may
    // still appear, so its id stays held.
    throw error
  }
}

/**
 * The caller was told this tab failed, yet the renderer may still have opened it: it is closed,
 * and its id freed only on the renderer's "closed" or "not found", so no late guest registers
 * unmarked. With main owning the layout, the renderer waits for an open still pending, closes a
 * tab main's frame drew, and answers this cancel "not found" only when main refused the open in a
 * way that shows no tab holds the id. Otherwise, as when the open's outcome is unknown, main said
 * the id is taken, or the open's workspace was deleted or retired before it settled, it answers an
 * error. Any error or timeout keeps the id held.
 */
async function cancelUnsettledBrowserTab(windowId: number, browserPageId: string): Promise<void> {
  try {
    await closeBrowserTabInRenderer(windowId, browserPageId, undefined, { cancelsOpen: true })
  } catch (error) {
    if (!(error instanceof BrowserError && error.code === 'browser_tab_not_found')) {
      // Unconfirmed: the id stays held until the tab registers or closes, or the window does.
      return
    }
  }
  forgetExpectedBrowserPageDrive(browserPageId)
}

export async function createBrowserTabInRenderer(
  host: Pick<RuntimeBrowserCommandHost, 'getAuthoritativeWindowId'>,
  url: string,
  worktreeId: string | undefined,
  profileId: string | undefined,
  sessionPartition: string | undefined,
  activate?: boolean,
  requestedPageId?: string,
  /** Used only when `worktreeId` is unset and no workspace is active in the renderer. */
  fallbackWorktreeId?: string,
  split?: { direction: BrowserTabSplitDirection; fromTabId?: string },
  /** Opens a paired server's This-device tab beside this client-hosted page instead of locally. */
  clientHostedSourcePageId?: string,
  /** Layout owner: the tab the page joins, or the tab a new tab follows. */
  place?: { browserTabId?: string; afterTabId?: string }
): Promise<{ browserPageId: string }> {
  const windowId = host.getAuthoritativeWindowId()
  const desktop = getRuntimeDesktopSurface()
  const withCaller = captureActiveRpcCall()
  const request: Omit<BrowserTabCreateRequest, 'requestId'> = {
    url,
    worktreeId,
    ...(requestedPageId ? { browserPageId: requestedPageId } : {}),
    // undefined preserves renderer default-profile inheritance; null would override it.
    sessionProfileId: profileId,
    sessionPartition,
    activate,
    ...(fallbackWorktreeId ? { fallbackWorktreeId } : {}),
    ...(clientHostedSourcePageId ? { clientHostedSourcePageId } : {}),
    ...(split ? { split: split.direction, splitFromTabId: split.fromTabId } : {}),
    ...(place?.browserTabId ? { browserTabId: place.browserTabId } : {}),
    ...(place?.afterTabId ? { afterTabId: place.afterTabId } : {})
  }
  const reply = await desktop.requestRenderer<{
    requestId: string
    browserPageId?: string
    error?: string
  }>(windowId, {
    channel: 'browser:requestTabCreate',
    replyChannel: 'browser:tabCreateReply',
    payload: request,
    timeoutMs: clientHostedSourcePageId ? CLIENT_HOSTED_TAB_CREATE_TIMEOUT_MS : 10_000,
    timeoutMessage: TAB_CREATE_TIMEOUT_MESSAGE
  })
  if (reply.error) {
    // The renderer could not learn whether main's layout opened it: the tab may still appear.
    throw reply.error === BROWSER_TAB_CREATE_UNCONFIRMED
      ? new Error(reply.error)
      : new BrowserTabCreateRefusedError(reply.error)
  }
  const browserPageId = reply.browserPageId!
  withCaller(() =>
    retainBrowserMemoryPageForAgent(browserPageId, desktop.rendererIdOfWindow?.(windowId) ?? null)
  )

  return { browserPageId }
}
