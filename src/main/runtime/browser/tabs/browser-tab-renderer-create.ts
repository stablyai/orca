import { getRuntimeDesktopSurface } from '../../construction/runtime-desktop-surface'
import { captureActiveRpcCall } from '../../rpc/callers/active-call'
import { retainBrowserMemoryPageForAgent } from '../../../browser/guest-lifecycle/browser-page-memory'
import type { RuntimeBrowserCommandHost } from '../commands/browser-command-contracts'
import { BrowserError } from '../../../browser/browser-error'
import {
  expectBrowserPageDrive,
  forgetExpectedBrowserPageDrive,
  settleExpectedBrowserPageDrive
} from '../../../browser/guest-lifecycle/prompts/browser-page-drive-expectations'
import type { BrowserTabSplitDirection } from '../../../../shared/browser/workspaces/browser-tab-split-direction'
import type { BrowserTabCreateRequest } from '../../../../shared/browser/workspaces/browser-tab-create-request'
import { closeBrowserTabInRenderer } from './browser-tab-renderer-close'

// Covers placement probe (15s) + browser.tabCreate (15s) + snapshot refresh (15s) + materialization (8s).
const CLIENT_HOSTED_TAB_CREATE_TIMEOUT_MS = 60_000
const TAB_CREATE_TIMEOUT_MESSAGE = 'Tab creation timed out'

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
    // A renderer that went away may restore the tab as it reloads, so its id stays held.
    throw error
  }
}

/**
 * The caller was told this tab failed, yet the renderer may still have opened it: it is closed,
 * and its id freed only once the renderer confirms it is gone, so no late guest registers unmarked.
 * The renderer answers a close only once the create sent before it settled, even one its layout
 * is still opening, so "not found" means no tab will open under this id.
 */
async function cancelUnsettledBrowserTab(windowId: number, browserPageId: string): Promise<void> {
  try {
    await closeBrowserTabInRenderer(windowId, browserPageId, undefined)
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
    throw new BrowserTabCreateRefusedError(reply.error)
  }
  const browserPageId = reply.browserPageId!
  withCaller(() =>
    retainBrowserMemoryPageForAgent(browserPageId, desktop.rendererIdOfWindow?.(windowId) ?? null)
  )

  return { browserPageId }
}
