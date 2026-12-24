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
import { createPdfPageOpenAuthority, isOwnerDocumentNavigation } from './pdf-page-open-authority'

export const OWNERSHIP_BOT_OPEN_CHANNEL = 'ownership:botOpen'
export const OWNERSHIP_CONSUME_PENDING_BOT_OPEN_CHANNEL = 'ownership:consumePendingBotOpen'

const PENDING_BOT_OPEN_TTL_MS = 30_000

const readyWebContentsIds = new Set<number>()
const trackedContents = new WeakSet<WebContents>()
const pdfAuthority = createPdfPageOpenAuthority()
const pendingByWebContentsId = new Map<
  number,
  { readonly request: BotOpenRequest; readonly until: number; ignoreNextStart: boolean }
>()

function trackWebContentsDisposal(contents: WebContents): void {
  const id = contents.id
  if (trackedContents.has(contents)) {
    return
  }
  trackedContents.add(contents)
  contents.once('destroyed', () => {
    readyWebContentsIds.delete(id)
    const handle = pendingByWebContentsId.get(id)?.request.pdfPageHandle
    if (handle) {
      pdfAuthority.retire(handle)
    }
    pendingByWebContentsId.delete(id)
  })
  contents.on('did-start-navigation', (event, _url, inPlace, mainFrame) => {
    const pending = pendingByWebContentsId.get(id)
    if (!pending?.request.pdfPageHandle || !isOwnerDocumentNavigation(event, inPlace, mainFrame)) {
      return
    }
    if (pending.ignoreNextStart) {
      pending.ignoreNextStart = false
      return
    }
    pdfAuthority.retire(pending.request.pdfPageHandle)
    pendingByWebContentsId.delete(id)
  })
}

function setPendingBotOpen(
  contents: WebContents,
  request: BotOpenRequest,
  ignoreNextStart: boolean
): void {
  trackWebContentsDisposal(contents)
  const previous = pendingByWebContentsId.get(contents.id)?.request.pdfPageHandle
  if (previous && previous !== request.pdfPageHandle) {
    pdfAuthority.retire(previous)
  }
  pendingByWebContentsId.set(contents.id, {
    request,
    until: Date.now() + PENDING_BOT_OPEN_TTL_MS,
    ignoreNextStart
  })
}

function bindPdfPageHandle(handle: string, owner: WebContents): boolean {
  return pdfAuthority.bind(handle, owner, (revoked) => {
    if (!owner.isDestroyed()) {
      try {
        owner.send('ownership:pdfPageOpenRevoked', revoked)
      } catch {
        // The owner may be closing.
      }
    }
  })
}

function stampSourceTurn(request: BotOpenRequest, owner: WebContents): BotOpenRequest {
  const turn = request.pdfPageHandle && pdfAuthority.sourceTurn(request.pdfPageHandle, owner)
  return turn ? { ...request, pdfPageSourceTurn: turn } : request
}

/** Consume any buffered bot-open request for this window and mark it ready for live pushes. */
export function consumePendingBotOpen(sender: WebContents): BotOpenRequest | null {
  trackWebContentsDisposal(sender)
  readyWebContentsIds.add(sender.id)
  const entry = pendingByWebContentsId.get(sender.id)
  pendingByWebContentsId.delete(sender.id)
  if (!entry || Date.now() > entry.until) {
    if (entry?.request.pdfPageHandle) {
      pdfAuthority.retire(entry.request.pdfPageHandle)
    }
    return null
  }
  if (entry.request.pdfPageHandle && !bindPdfPageHandle(entry.request.pdfPageHandle, sender)) {
    return null
  }
  return stampSourceTurn(entry.request, sender)
}

/** Reset pending/ready tracking when the IPC handler is disposed (tests/shutdown). */
export function resetBotOpenRoutingState(): void {
  pdfAuthority.reset()
  readyWebContentsIds.clear()
  pendingByWebContentsId.clear()
}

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
  if (
    created ||
    window.webContents.isLoadingMainFrame() ||
    !readyWebContentsIds.has(webContentsId)
  ) {
    setPendingBotOpen(
      window.webContents,
      request,
      created && !window.webContents.isLoadingMainFrame() && !window.webContents.getURL()
    )
    return true
  }
  const previous = pendingByWebContentsId.get(webContentsId)?.request.pdfPageHandle
  if (previous && previous !== request.pdfPageHandle) {
    pdfAuthority.retire(previous)
  }
  pendingByWebContentsId.delete(webContentsId)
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
  // A chat popped out into its own tab window lives there rather than in the home's window (§8).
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

  return await deliverBotOpenToOwner(homeOwnerKey, request, {
    focus: request.target.kind !== 'web' || !request.target.background,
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
