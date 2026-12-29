import { getRuntimeDesktopSurface } from '../../construction/runtime-desktop-surface'
import { captureRemoteCliBrowserRevocation } from '../../desktop-browser-bridge/remote-cli-browser-scope'
import { captureActiveRpcCall } from '../../rpc/callers/active-call'
import { retainBrowserMemoryPageForAgent } from '../../../browser/guest-lifecycle/browser-page-memory'
import { BrowserError } from '../../../browser/browser-error'
import { browserSessionRegistry } from '../../../browser/sessions/profiles/browser-session-registry'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { BrowserTabSplitDirection } from '../../../../shared/browser/workspaces/browser-tab-split-direction'
import type { BrowserTabCreateRequest } from '../../../../shared/browser/workspaces/browser-tab-create-request'
import {
  resolveReadyBrowserTargetWindow,
  type BrowserTargetWindowHost
} from './browser-target-window'

// Covers placement probe (15s) + browser.tabCreate (15s) + snapshot refresh (15s) + materialization (8s).
const CLIENT_HOSTED_TAB_CREATE_TIMEOUT_MS = 60_000
const TAB_CREATE_TIMEOUT_MS = 10_000

type BrowserTabCreatePlace = {
  browserTabId?: string
  targetGroupId?: string
  afterTabId?: string
  hostId?: ExecutionHostId
  ownerPageId?: string
  onThisDevice?: boolean
  thisDeviceSelector?: string
  thisDeviceWslFolder?: string
  signal?: AbortSignal
}

export async function createBrowserTabInRenderer(
  host: BrowserTargetWindowHost,
  url: string,
  worktreeId: string | undefined,
  profileId: string | null | undefined,
  sessionPartition: string | undefined,
  activate?: boolean,
  requestedPageId?: string,
  fallbackWorktreeId?: string,
  split?: { direction: BrowserTabSplitDirection; fromTabId?: string },
  clientHostedSourcePageId?: string,
  place?: BrowserTabCreatePlace
): Promise<{ browserPageId: string }> {
  const assertNotRevoked = captureRemoteCliBrowserRevocation()
  const desktop = getRuntimeDesktopSurface()
  const ownerPageId = clientHostedSourcePageId ?? place?.browserTabId ?? place?.ownerPageId
  const totalTimeoutMs = clientHostedSourcePageId
    ? CLIENT_HOSTED_TAB_CREATE_TIMEOUT_MS
    : TAB_CREATE_TIMEOUT_MS
  const targetWindow = await resolveReadyBrowserTargetWindow(
    host,
    {
      worktreeId,
      hostId: place?.hostId,
      browserPageId: ownerPageId,
      tabId: ownerPageId ? undefined : (split?.fromTabId ?? place?.afterTabId)
    },
    totalTimeoutMs
  )
  assertNotRevoked()
  place?.signal?.throwIfAborted()
  if (targetWindow.remainingMs <= 0) {
    throw new Error('Tab creation timed out')
  }
  const windowId = targetWindow.windowId
  if (typeof profileId === 'string' && !browserSessionRegistry.resolveKnownPartition(profileId)) {
    throw new BrowserError('invalid_argument', `Browser profile ${profileId} was not found`)
  }
  const hostDefault =
    profileId === undefined ? browserSessionRegistry.getDefaultNewTabProfile() : undefined
  const withCaller = captureActiveRpcCall()
  const request: Omit<BrowserTabCreateRequest, 'requestId'> = {
    url,
    worktreeId,
    ...(requestedPageId ? { browserPageId: requestedPageId } : {}),
    // undefined preserves renderer default-profile inheritance; null explicitly selects built-in Default.
    sessionProfileId: profileId,
    sessionPartition,
    ...(hostDefault
      ? {
          hostDefaultProfileId: browserSessionRegistry.getDefaultProfileId(),
          ...(hostDefault.id !== 'default' ? { hostDefaultPartition: hostDefault.partition } : {})
        }
      : {}),
    activate,
    ...(fallbackWorktreeId ? { fallbackWorktreeId } : {}),
    ...(clientHostedSourcePageId ? { clientHostedSourcePageId } : {}),
    ...(split ? { split: split.direction, splitFromTabId: split.fromTabId } : {}),
    ...(place?.onThisDevice ? { onThisDevice: true } : {}),
    ...(place?.thisDeviceSelector ? { thisDeviceSelector: place.thisDeviceSelector } : {}),
    ...(place?.thisDeviceWslFolder ? { thisDeviceWslFolder: place.thisDeviceWslFolder } : {}),
    ...(place?.browserTabId ? { browserTabId: place.browserTabId } : {}),
    ...(place?.targetGroupId ? { targetGroupId: place.targetGroupId } : {}),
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
    timeoutMs: targetWindow.remainingMs,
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
