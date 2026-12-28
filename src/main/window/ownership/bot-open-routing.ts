import { app, type BrowserWindow, type IpcMainInvokeEvent, type WebContents } from 'electron'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { structuredAgentSessionTabId } from '../../../shared/agent-session/view/structured-agent-session-projection'
import {
  parseBotOpenRequest,
  type BotOpenRequest
} from '../../../shared/window-ownership/bot-open-request'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import { isBackgroundLaunch } from '../activation/foreground-activation-policy'
import { safelyRevealWindow } from '../activation/focus-existing-window'
import type { AppWindowEntry } from '../app-window-registry'
import { appWindowByKey, isAppWindowRendererCrashed } from '../app-window-registry'
import { ownerOf, ownerOfTab } from '../app-window-routing'
import { openMainWindowIfAvailable, selectWorkspace } from './workspace-selection'

export const OWNERSHIP_BOT_OPEN_CHANNEL = 'ownership:botOpen'
export const OWNERSHIP_CONSUME_PENDING_BOT_OPEN_CHANNEL = 'ownership:consumePendingBotOpen'

const PENDING_BOT_OPEN_TTL_MS = 30_000

type ItemClick = {
  readonly order: number
  readonly at: number
  readonly home: WorkspaceIdentity
  awaitingConfirmation?: boolean
}
let nextItemOrder = 0
// Outlives windows: Home can move back before an old read finishes, after the newer window closes.
const latestItemOrderByHome = new Map<WorkspaceIdentity, number>()
const lastItemClick = new Map<number, ItemClick>()
const readyWebContentsIds = new Set<number>()
const pendingByWebContentsId = new Map<
  number,
  { readonly request: BotOpenRequest; readonly until: number }
>()

function trackWebContentsDisposal(contents: WebContents): void {
  const id = contents.id
  if (readyWebContentsIds.has(id) || pendingByWebContentsId.has(id)) {
    return
  }
  contents.once('destroyed', () => {
    lastItemClick.delete(id)
    readyWebContentsIds.delete(id)
    pendingByWebContentsId.delete(id)
  })
}

// An overwritten or expired item never reaches the renderer to release its claim.
function discardPendingBotOpen(id: number): void {
  const order = pendingByWebContentsId.get(id)?.request.itemOpenOrder
  if (order !== undefined && lastItemClick.get(id)?.order === order) {
    lastItemClick.delete(id)
  }
  pendingByWebContentsId.delete(id)
}

function expirePendingBotOpen(id: number): void {
  const pending = pendingByWebContentsId.get(id)
  if (pending && Date.now() > pending.until) {
    discardPendingBotOpen(id)
  }
}

/** Consume any buffered bot-open request for this window and mark it ready for live pushes. */
export function consumePendingBotOpen(sender: WebContents): BotOpenRequest | null {
  trackWebContentsDisposal(sender)
  readyWebContentsIds.add(sender.id)
  expirePendingBotOpen(sender.id)
  const entry = pendingByWebContentsId.get(sender.id)
  pendingByWebContentsId.delete(sender.id)
  return entry?.request ?? null
}

/** Reset pending/ready tracking when the IPC handler is disposed (tests/shutdown). */
export function resetBotOpenRoutingState(): void {
  latestItemOrderByHome.clear()
  lastItemClick.clear()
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
    readonly click?: ItemClick
    readonly beforeOpen?: (window: BrowserWindow) => void
  }
): Promise<boolean | 'occupied'> {
  const resolved = await resolveOwnerWindow(ownerKey)
  if (!resolved) {
    return false
  }
  const { window, created } = resolved
  const { click } = options
  if (click) {
    // Check before buffering or sending. Both paths could displace a newer click.
    const id = window.webContents.id
    expirePendingBotOpen(id)
    const selected = lastItemClick.get(id)
    if (latestItemOrderByHome.get(click.home) !== click.order || selected?.order === click.order) {
      return true
    }
    // A different Home only needs this window until it finishes moving or gives up.
    if (
      selected &&
      selected.order > click.order &&
      latestItemOrderByHome.get(selected.home) === selected.order &&
      (selected.awaitingConfirmation || ownerOf(selected.home) === ownerKey)
    ) {
      return 'occupied'
    }
    request = { ...request, itemOpenOrder: click.order }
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
    trackWebContentsDisposal(window.webContents)
    discardPendingBotOpen(webContentsId)
    pendingByWebContentsId.set(webContentsId, {
      request,
      until: Date.now() + PENDING_BOT_OPEN_TTL_MS
    })
  } else {
    options.beforeOpen?.(window)
    window.webContents.send(OWNERSHIP_BOT_OPEN_CHANNEL, request)
    discardPendingBotOpen(webContentsId)
  }
  // A failed send must not displace the selection already in this window.
  if (click) {
    lastItemClick.set(webContentsId, {
      ...click,
      awaitingConfirmation: request.hostId !== LOCAL_EXECUTION_HOST_ID
    })
  }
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
    return (await deliverBotOpenToOwner(tabOwnerKey, request, { focus: true })) === true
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

  const click =
    request.target.kind === 'item' && !request.reviewId
      ? { order: ++nextItemOrder, at: Date.now(), home: homeIdentity }
      : undefined
  if (click) {
    latestItemOrderByHome.set(homeIdentity, click.order)
  }
  const delivery = await deliverBotOpenToOwner(homeOwnerKey, request, {
    click,
    focus: request.target.kind !== 'web' || !request.target.background,
    beforeOpen
  })
  return delivery !== false
}

export function registerBotOpenRoutingIpc(
  bindHandler: (
    channel: string,
    handler: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown
  ) => void,
  assertFullTrust: (channel: string, sender: WebContents) => void
): void {
  bindHandler(OWNERSHIP_BOT_OPEN_CHANNEL, async (event, rawRequest: unknown) => {
    assertFullTrust(OWNERSHIP_BOT_OPEN_CHANNEL, event.sender)
    const parsed = parseBotOpenRequest(rawRequest)
    if (parsed?.target.kind === 'item' && parsed.itemOpenOrder !== undefined) {
      const senderId = event.sender.id
      const click = lastItemClick.get(senderId)
      if (
        click?.order !== parsed.itemOpenOrder ||
        latestItemOrderByHome.get(click.home) !== click.order
      ) {
        return { ok: true }
      }
      if (parsed.itemOpenCancelled) {
        lastItemClick.delete(senderId)
        // A window can finish reopening after the sender has already moved on.
        latestItemOrderByHome.delete(click.home)
        return { ok: true }
      }
      // A stale renderer snapshot must never send this request back to the same window.
      const owner = ownerOf(click.home)
      try {
        if (appWindowByKey(owner)?.window.webContents === event.sender) {
          return { ok: true, stillOwner: true }
        }
        const request = { ...parsed, target: { ...parsed.target, forwardedClickAt: click.at } }
        const ok = await deliverBotOpenToOwner(owner, request, { focus: false, click })
        if (ok && lastItemClick.get(senderId) === click) {
          lastItemClick.delete(senderId)
        }
        return ok === 'occupied' ? { ok: false, occupied: true } : { ok }
      } finally {
        // The old window is no longer waiting, even if forwarding failed.
        click.awaitingConfirmation = false
      }
    }
    return { ok: parsed ? await routeBotOpenInMain(parsed) : false }
  })
  bindHandler(OWNERSHIP_CONSUME_PENDING_BOT_OPEN_CHANNEL, (event) => {
    assertFullTrust(OWNERSHIP_CONSUME_PENDING_BOT_OPEN_CHANNEL, event.sender)
    return consumePendingBotOpen(event.sender)
  })
}
