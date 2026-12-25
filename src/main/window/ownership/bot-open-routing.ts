import { app, type BrowserWindow, type IpcMainInvokeEvent, type WebContents } from 'electron'
import { structuredAgentSessionTabId } from '../../../shared/agent-session/view/structured-agent-session-projection'
import {
  parseBotOpenRequest,
  type BotOpenQuestion,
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

export const OWNERSHIP_BOT_OPEN_CHANNEL = 'ownership:botOpen'
export const OWNERSHIP_CONSUME_PENDING_BOT_OPEN_CHANNEL = 'ownership:consumePendingBotOpen'

const PENDING_BOT_OPEN_TTL_MS = 30_000

const readyWebContentsIds = new Set<number>()
type PendingBotOpen = {
  readonly request: BotOpenRequest
  readonly until: number
  /** False only when the window closed before taking the open. */
  readonly settle: (taken: boolean) => void
}
const pendingByWebContentsId = new Map<number, PendingBotOpen>()

let latestOpen = 0

function questionOf(request: BotOpenRequest): BotOpenQuestion | undefined {
  return request.target.kind === 'chat' ? request.target.question : undefined
}

/** A newer open, to any window, drops a question no window has taken yet. */
function beginBotOpen(request: BotOpenRequest): () => boolean {
  if (request.target.kind === 'web' && request.target.background) {
    return () => true
  }
  const open = ++latestOpen
  for (const [id, pending] of pendingByWebContentsId) {
    if (questionOf(pending.request)) {
      dropPendingBotOpen(id)
    }
  }
  return () => open === latestOpen
}

function dropPendingBotOpen(id: number, taken = true): PendingBotOpen | undefined {
  const pending = pendingByWebContentsId.get(id)
  pendingByWebContentsId.delete(id)
  pending?.settle(taken)
  return pending
}

function trackWebContentsDisposal(contents: WebContents): void {
  const id = contents.id
  if (readyWebContentsIds.has(id) || pendingByWebContentsId.has(id)) {
    return
  }
  contents.once('destroyed', () => {
    readyWebContentsIds.delete(id)
    dropPendingBotOpen(id, false)
  })
}

function setPendingBotOpen(contents: WebContents, request: BotOpenRequest): Promise<boolean> {
  dropPendingBotOpen(contents.id)
  trackWebContentsDisposal(contents)
  const { promise, resolve } = Promise.withResolvers<boolean>()
  pendingByWebContentsId.set(contents.id, {
    request,
    until: Date.now() + PENDING_BOT_OPEN_TTL_MS,
    settle: resolve
  })
  return promise
}

/** Consume any buffered bot-open request for this window and mark it ready for live pushes. */
export function consumePendingBotOpen(sender: WebContents): BotOpenRequest | null {
  trackWebContentsDisposal(sender)
  readyWebContentsIds.add(sender.id)
  const entry = dropPendingBotOpen(sender.id)
  if (!entry || Date.now() <= entry.until) {
    return entry?.request ?? null
  }
  const { request } = entry
  const question = questionOf(request)
  // This window was already raised for the question, so it says the jump was lost.
  return question && request.target.kind === 'chat'
    ? { ...request, target: { ...request.target, question: { ...question, expired: true } } }
    : null
}

/** Reset pending/ready tracking when the IPC handler is disposed (tests/shutdown). */
export function resetBotOpenRoutingState(): void {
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
    readonly isCurrent?: () => boolean
  }
): Promise<boolean> {
  const resolved = await resolveOwnerWindow(ownerKey)
  if (options.isCurrent?.() === false) {
    return true
  }
  if (!resolved) {
    return false
  }
  const { window, created } = resolved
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
    const taken = setPendingBotOpen(window.webContents, request)
    // Only a question's sender waits, to say the jump was lost if this window closes first.
    return questionOf(request) ? await taken : true
  }
  dropPendingBotOpen(webContentsId)
  options.beforeOpen?.(window)
  window.webContents.send(OWNERSHIP_BOT_OPEN_CHANNEL, request)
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
  const isCurrent = beginBotOpen(request)

  if (request.target.kind === 'chat' && request.target.question && !request.reviewId) {
    // Straight to the chat's own window: selecting it first would count as the user moving on.
    const tabId = structuredAgentSessionTabId(request.target.sessionId)
    return await deliverBotOpenToOwner(ownerOfTab(homeIdentity, tabId), request, {
      focus: true,
      isCurrent
    })
  }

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
  bindHandler(OWNERSHIP_BOT_OPEN_CHANNEL, async (event, rawRequest: unknown) => {
    assertFullTrust(OWNERSHIP_BOT_OPEN_CHANNEL, event.sender)
    const parsed = parseBotOpenRequest(rawRequest)
    return { ok: parsed ? await routeBotOpenInMain(parsed) : false }
  })
  bindHandler(OWNERSHIP_CONSUME_PENDING_BOT_OPEN_CHANNEL, (event) => {
    assertFullTrust(OWNERSHIP_CONSUME_PENDING_BOT_OPEN_CHANNEL, event.sender)
    return consumePendingBotOpen(event.sender)
  })
}
