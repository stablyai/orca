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
  deliveredTo?: number
  awaitingConfirmation?: boolean
}
let nextItemOrder = 0
const resolvingItemByHome = new Map<WorkspaceIdentity, number>()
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

function setPendingBotOpen(contents: WebContents, request: BotOpenRequest): void {
  trackWebContentsDisposal(contents)
  pendingByWebContentsId.set(contents.id, {
    request,
    until: Date.now() + PENDING_BOT_OPEN_TTL_MS
  })
}

/** Consume any buffered bot-open request for this window and mark it ready for live pushes. */
export function consumePendingBotOpen(sender: WebContents): BotOpenRequest | null {
  trackWebContentsDisposal(sender)
  readyWebContentsIds.add(sender.id)
  const entry = pendingByWebContentsId.get(sender.id)
  pendingByWebContentsId.delete(sender.id)
  if (!entry || Date.now() > entry.until) {
    return null
  }
  return entry.request
}

/** Reset pending/ready tracking when the IPC handler is disposed (tests/shutdown). */
export function resetBotOpenRoutingState(): void {
  resolvingItemByHome.clear()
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
): Promise<boolean> {
  // A main-window reopen can outlast both a newer click on this Home and its destination.
  // Only the latest lookup may finish. Removing its entry also invalidates older lookups.
  const { click } = options
  if (click) {
    if ((resolvingItemByHome.get(click.home) ?? 0) >= click.order) {
      return true
    }
    if (click.deliveredTo === undefined) {
      // Retire earlier confirmations as soon as a fresh click arrives, even if its lookup fails.
      for (const [id, previous] of lastItemClick) {
        if (previous.home === click.home) {
          lastItemClick.delete(id)
        }
      }
    }
    resolvingItemByHome.set(click.home, click.order)
  }
  let resolved
  try {
    resolved = await resolveOwnerWindow(ownerKey)
    if (click && resolvingItemByHome.get(click.home) !== click.order) {
      return true
    }
  } finally {
    if (click && resolvingItemByHome.get(click.home) === click.order) {
      resolvingItemByHome.delete(click.home)
    }
  }
  if (!resolved) {
    return false
  }
  const { window, created } = resolved
  if (click) {
    // Check before buffering or sending. Both paths could displace a newer click.
    const id = window.webContents.id
    if (click.deliveredTo === id) {
      return true
    }
    const selected = lastItemClick.get(id)
    if (selected && selected.order > click.order) {
      if (selected.home === click.home) {
        return true
      }
      // A pending handoff still needs this window. A displayed Home can move independently.
      if (selected.awaitingConfirmation || ownerOf(selected.home) === ownerKey) {
        return false
      }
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
    setPendingBotOpen(window.webContents, request)
  } else {
    pendingByWebContentsId.delete(webContentsId)
    options.beforeOpen?.(window)
    window.webContents.send(OWNERSHIP_BOT_OPEN_CHANNEL, request)
  }
  // Only a successful send or queue write transfers the selection to this window.
  if (click) {
    if (click.deliveredTo !== undefined && lastItemClick.get(click.deliveredTo) === click) {
      lastItemClick.delete(click.deliveredTo)
    }
    click.deliveredTo = webContentsId
    click.awaitingConfirmation = request.hostId !== LOCAL_EXECUTION_HOST_ID
    lastItemClick.set(webContentsId, click)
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

  const click =
    request.target.kind === 'item' && !request.reviewId
      ? { order: ++nextItemOrder, at: Date.now(), home: homeIdentity }
      : undefined
  const forwarded = request.target.kind === 'item' && request.target.forwardedClickAt !== undefined
  return await deliverBotOpenToOwner(homeOwnerKey, request, {
    click,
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
  bindHandler(OWNERSHIP_BOT_OPEN_CHANNEL, async (event, rawRequest: unknown) => {
    assertFullTrust(OWNERSHIP_BOT_OPEN_CHANNEL, event.sender)
    const parsed = parseBotOpenRequest(rawRequest)
    if (parsed?.target.kind === 'item' && parsed.itemOpenOrder !== undefined) {
      const click = lastItemClick.get(event.sender.id)
      if (click?.order !== parsed.itemOpenOrder || click.deliveredTo !== event.sender.id) {
        return { ok: true }
      }
      // A stale renderer snapshot must never send this request back to the same window.
      const owner = ownerOf(workspaceIdentityOf(parsed.hostId, parsed.homeWorkspaceKey))
      if (appWindowByKey(owner)?.window.webContents === event.sender) {
        click.awaitingConfirmation = false
        return { ok: true, stillOwner: true }
      }
      const request = { ...parsed, target: { ...parsed.target, forwardedClickAt: click.at } }
      return { ok: await deliverBotOpenToOwner(owner, request, { focus: false, click }) }
    }
    return { ok: parsed ? await routeBotOpenInMain(parsed) : false }
  })
  bindHandler(OWNERSHIP_CONSUME_PENDING_BOT_OPEN_CHANNEL, (event) => {
    assertFullTrust(OWNERSHIP_CONSUME_PENDING_BOT_OPEN_CHANNEL, event.sender)
    return consumePendingBotOpen(event.sender)
  })
}
