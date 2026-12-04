import { getRuntimeDesktopSurface } from '../../construction/runtime-desktop-surface'
import { captureActiveRpcCall } from '../../rpc/callers/active-call'
import { retainBrowserMemoryPageForAgent } from '../../../browser/guest-lifecycle/browser-page-memory'
import type { RuntimeBrowserCommandHost } from '../commands/browser-command-contracts'
import { BrowserError } from '../../../browser/browser-error'
import {
  expectBrowserPageDrive,
  forgetExpectedBrowserPageDrive
} from '../../../browser/guest-lifecycle/prompts/browser-page-drive-expectations'
import type { BrowserTabSplitDirection } from '../../../../shared/browser/workspaces/browser-tab-split-direction'
import type { BrowserTabCreateRequest } from '../../../../shared/browser/workspaces/browser-tab-create-request'

// Covers placement probe (15s) + browser.tabCreate (15s) + snapshot refresh (15s) + materialization (8s).
const CLIENT_HOSTED_TAB_CREATE_TIMEOUT_MS = 60_000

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
    return await createBrowserTabInRenderer(
      host,
      url,
      worktreeId,
      profileId,
      sessionPartition,
      activate,
      expectedPageId,
      ...rest
    )
  } catch (error) {
    // Only a refusal frees the id: a renderer that timed out may still open the tab under it.
    if (error instanceof BrowserTabCreateRefusedError) {
      forgetExpectedBrowserPageDrive(expectedPageId)
    }
    throw error
  }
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
    timeoutMessage: 'Tab creation timed out'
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
