import { app, type BrowserWindow, type IpcMainInvokeEvent, type WebContents } from 'electron'
import { structuredAgentSessionTabId } from '../../../shared/agent-session/view/structured-agent-session-projection'
import {
  parseBotOpenRequest,
  type BotOpenRequest
} from '../../../shared/window-ownership/bot-open-request'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf
} from '../../../shared/window-ownership/window-claims'
import { isBackgroundLaunch } from '../activation/foreground-activation-policy'
import { safelyRevealWindow } from '../activation/focus-existing-window'
import type { AppWindowEntry } from '../app-window-registry'
import { appWindowByKey, isAppWindowRendererCrashed } from '../app-window-registry'
import { ownerOf, ownerOfTab } from '../app-window-routing'
import { openMainWindowIfAvailable, selectWorkspace } from './workspace-selection'
import {
  pdfAuthority,
  setPendingBotOpen,
  bindPdfPageHandle,
  stampSourceTurn,
  isReadyWebContents,
  clearPendingForDelivery,
  consumePendingBotOpen
} from './bot-open-pending'
export { consumePendingBotOpen, resetBotOpenRoutingState } from './bot-open-pending'

export const OWNERSHIP_BOT_OPEN_CHANNEL = 'ownership:botOpen'
export const OWNERSHIP_CONSUME_PENDING_BOT_OPEN_CHANNEL = 'ownership:consumePendingBotOpen'

function isCrashedWithoutReload(entry: AppWindowEntry): boolean {
  return isAppWindowRendererCrashed(entry) && !entry.window.webContents.isLoadingMainFrame()
}

async function resolveOwnerWindow(
  ownerKey: string
): Promise<{ readonly window: BrowserWindow; readonly created: boolean } | null> {
  const live = appWindowByKey(ownerKey)
  if (live) {
    return isCrashedWithoutReload(live) ? null : { window: live.window, created: false }
  }
  if (ownerKey !== MAIN_WINDOW_KEY) {
    return null
  }
  if (!(await openMainWindowIfAvailable())) {
    return null
  }
  const reopened = appWindowByKey(MAIN_WINDOW_KEY)
  if (!reopened || isCrashedWithoutReload(reopened)) {
    return null
  }
  return { window: reopened.window, created: true }
}

async function deliverBotOpenToOwner(
  ownerKey: string,
  request: BotOpenRequest,
  options: {
    readonly focus: boolean
    readonly beforeOpen?: (window: BrowserWindow) => void
  }
): Promise<boolean> {
  const resolved = await resolveOwnerWindow(ownerKey)
  if (!resolved) {
    return false
  }
  const { window, created } = resolved
  if (request.pdfPageHandle && !pdfAuthority.active(request.pdfPageHandle)) {
    return false
  }
  if (options.focus) {
    if (process.platform === 'darwin' && !isBackgroundLaunch()) {
      try {
        app.focus({ steal: true })
      } catch {
        // Best-effort; safelyRevealWindow still brings the target forward.
      }
    }
    safelyRevealWindow(window)
  }
  if (window.isDestroyed() || window.webContents.isDestroyed()) {
    return false
  }

  const webContentsId = window.webContents.id
  if (created || window.webContents.isLoadingMainFrame() || !isReadyWebContents(webContentsId)) {
    setPendingBotOpen(
      window.webContents,
      request,
      created && !window.webContents.isLoadingMainFrame() && !window.webContents.getURL()
    )
    return true
  }
  clearPendingForDelivery(webContentsId, request.pdfPageHandle)
  if (request.pdfPageHandle && !bindPdfPageHandle(request.pdfPageHandle, window.webContents)) {
    return false
  }
  options.beforeOpen?.(window)
  window.webContents.send(OWNERSHIP_BOT_OPEN_CHANNEL, stampSourceTurn(request, window.webContents))
  return true
}

async function routePoppedOutChatTab(
  homeIdentity: ReturnType<typeof workspaceIdentityOf>,
  homeOwnerKey: string,
  request: BotOpenRequest
): Promise<boolean> {
  if (request.target.kind !== 'chat') {
    return false
  }
  const tabId = structuredAgentSessionTabId(request.target.sessionId)
  const tabOwnerKey = ownerOfTab(homeIdentity, tabId)
  // A chat popped out into its own tab window lives there rather than in the home's window.
  if (tabOwnerKey === homeOwnerKey) {
    return false
  }
  if (request.reviewId) {
    return deliverBotOpenToOwner(tabOwnerKey, request, { focus: true })
  }
  const selected = await selectWorkspace(homeIdentity, { focus: true, tabId })
  if (!selected) {
    return false
  }
  if (request.target.draft || request.target.itemId) {
    await deliverBotOpenToOwner(tabOwnerKey, request, { focus: false })
  }
  return true
}

/** Route a cross-window bot surface open request to the window owning the bot's home (or tab).
 *  `beforeOpen` runs on a ready home window; a just-loaded one has nothing on screen to prepare. */
export async function routeBotOpenInMain(
  request: BotOpenRequest,
  beforeOpen?: (window: BrowserWindow) => void
): Promise<boolean> {
  const homeIdentity = workspaceIdentityOf(request.hostId, request.homeWorkspaceKey)
  const homeOwnerKey = ownerOf(homeIdentity)

  if (
    request.target.kind === 'chat' &&
    (await routePoppedOutChatTab(homeIdentity, homeOwnerKey, request))
  ) {
    return true
  }

  // The new owner may already have moved on while the previous window was reading the folder.
  const forwarded = request.target.kind === 'item' && request.target.forwardedClickAt !== undefined
  return await deliverBotOpenToOwner(homeOwnerKey, request, {
    focus: !forwarded && (request.target.kind !== 'web' || !request.target.background),
    beforeOpen
  })
}

export function registerBotOpenRoutingIpc(
  bindHandler: (
    channel: string,
    handler: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown
  ) => void,
  assertFullTrust: (channel: string, sender: WebContents) => void
): void {
  bindHandler(OWNERSHIP_BOT_OPEN_CHANNEL, async (event, rawRequest: unknown, rawTurn: unknown) => {
    assertFullTrust(OWNERSHIP_BOT_OPEN_CHANNEL, event.sender)
    const parsed = parseBotOpenRequest(rawRequest)
    if (!parsed) {
      return { ok: false }
    }
    if (parsed.target.kind !== 'file' || !parsed.target.pdfPage) {
      return { ok: await routeBotOpenInMain(parsed) }
    }
    if (typeof rawTurn !== 'number') {
      return { ok: false }
    }
    const handle = pdfAuthority.begin(event.sender, rawTurn)
    if (!handle) {
      return { ok: false }
    }
    const ok = await routeBotOpenInMain({ ...parsed, pdfPageHandle: handle })
    if (!ok) {
      pdfAuthority.retire(handle)
    }
    return { ok }
  })
  bindHandler('ownership:cancelPdfPageOpen', (event, turn: unknown) => {
    assertFullTrust('ownership:cancelPdfPageOpen', event.sender)
    if (typeof turn === 'number') {
      pdfAuthority.cancel(event.sender, turn)
    }
  })
  bindHandler('ownership:claimPdfPageOpen', (event, handle: unknown) => {
    assertFullTrust('ownership:claimPdfPageOpen', event.sender)
    return typeof handle === 'string' && pdfAuthority.claim(event.sender, handle)
  })
  bindHandler('ownership:releasePdfPageClaim', (event, handle: unknown) => {
    assertFullTrust('ownership:releasePdfPageClaim', event.sender)
    if (typeof handle === 'string') {
      pdfAuthority.unclaim(event.sender, handle)
    }
  })
  bindHandler('ownership:finishPdfPageClaim', (event, handle: unknown) => {
    assertFullTrust('ownership:finishPdfPageClaim', event.sender)
    if (typeof handle === 'string') {
      pdfAuthority.finish(event.sender, handle)
    }
  })
  bindHandler(OWNERSHIP_CONSUME_PENDING_BOT_OPEN_CHANNEL, (event) => {
    assertFullTrust(OWNERSHIP_CONSUME_PENDING_BOT_OPEN_CHANNEL, event.sender)
    return consumePendingBotOpen(event.sender)
  })
}
