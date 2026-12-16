import { getRuntimeDesktopSurface } from '../../construction/runtime-desktop-surface'
import { captureRemoteCliBrowserRevocation } from '../../desktop-browser-bridge/remote-cli-browser-scope'
import { captureActiveRpcCall } from '../../rpc/callers/active-call'
import { retainBrowserMemoryPageForAgent } from '../../../browser/guest-lifecycle/browser-page-memory'
import { BrowserError } from '../../../browser/browser-error'
import { browserSessionRegistry } from '../../../browser/sessions/profiles/browser-session-registry'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { BrowserOwnerWindowTarget } from '../commands/browser-command-contracts'
import type { BrowserTabSplitDirection } from '../../../../shared/browser/workspaces/browser-tab-split-direction'
import type { BrowserTabCreateRequest } from '../../../../shared/browser/workspaces/browser-tab-create-request'
import {
  resolveReadyBrowserTargetWindowId,
  type BrowserTargetWindowHost
} from './browser-target-window'

// Covers placement probe (15s) + browser.tabCreate (15s) + snapshot refresh (15s) + materialization (8s).
const CLIENT_HOSTED_TAB_CREATE_TIMEOUT_MS = 60_000
const TAB_CREATE_TIMEOUT_MS = 10_000

type BrowserTabCreatePlace = {
  browserTabId?: string
  afterTabId?: string
  hostId?: ExecutionHostId
  ownerPageId?: string
}

function browserTabCreateOwnerTarget(
  worktreeId: string | undefined,
  split: { direction: BrowserTabSplitDirection; fromTabId?: string } | undefined,
  clientHostedSourcePageId: string | undefined,
  place: BrowserTabCreatePlace | undefined
): BrowserOwnerWindowTarget {
  const browserPageId = clientHostedSourcePageId ?? place?.browserTabId ?? place?.ownerPageId
  return {
    worktreeId,
    hostId: place?.hostId,
    browserPageId,
    tabId: browserPageId ? undefined : (split?.fromTabId ?? place?.afterTabId)
  }
}

export async function createBrowserTabInRenderer(
  host: BrowserTargetWindowHost,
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
  /** Layout owner: the tab the page joins, the tab a new tab follows, or routing hints. */
  place?: BrowserTabCreatePlace
): Promise<{ browserPageId: string }> {
  // Capture before the readiness wait: sharing may end during it, and a revoked
  // bridged caller must not commit a tab after the wait succeeds.
  const assertNotRevoked = captureRemoteCliBrowserRevocation()
  const desktop = getRuntimeDesktopSurface()
  const windowId = await resolveReadyBrowserTargetWindowId(
    host,
    browserTabCreateOwnerTarget(worktreeId, split, clientHostedSourcePageId, place),
    TAB_CREATE_TIMEOUT_MS
  )
  assertNotRevoked()
  // Deleted while the renderer became ready: revalidate like profile switching, so an explicit
  // profile's captured id/partition is never dispatched after the wait. Undefined keeps the
  // renderer's default-profile inheritance below.
  if (profileId !== undefined) {
    const profile =
      browserSessionRegistry.getProfile(profileId) ??
      (profileId === 'default' ? browserSessionRegistry.getDefaultProfile() : null)
    if (!profile) {
      throw new BrowserError('invalid_argument', `Browser profile ${profileId} was not found`)
    }
  }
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
    timeoutMs: clientHostedSourcePageId
      ? CLIENT_HOSTED_TAB_CREATE_TIMEOUT_MS
      : TAB_CREATE_TIMEOUT_MS,
    timeoutMessage: 'Tab creation timed out'
  })
  if (reply.error) {
    throw new Error(reply.error)
  }
  const browserPageId = reply.browserPageId!
  withCaller(() =>
    retainBrowserMemoryPageForAgent(browserPageId, desktop.rendererIdOfWindow?.(windowId) ?? null)
  )

  return { browserPageId }
}
