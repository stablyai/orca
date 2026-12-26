import { structuredAgentSessionTabId } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { BotOpenTarget } from '../../../../../shared/window-ownership/bot-open-request'
import { currentLinkOpenTurn, subscribeLinkOpenRequests } from '@/lib/links/link-open-request'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import {
  hasWindowOwnershipSnapshotHydrated,
  isCurrentTabWindowWorkspace,
  isTabOwnedByThisWindow,
  isWorkspaceOwnedByThisWindow,
  routeWorkspaceSelectionToOwner,
  splitWindowsElsewhere,
  workspaceRefForRenderer
} from './window-ownership-client'

export type RoutableBotHome = {
  readonly id: string
  readonly hostId: ExecutionHostId
  readonly folderWorkspaceId: string
}

// Re-entry guard: prevents a window applying an owner-routed bot open from bouncing it back to main
// if its ownership snapshot has not landed yet during boot.
let ownerRoutingDepth = 0

export function isFromOwnerRouting(): boolean {
  return ownerRoutingDepth > 0
}

export function runFromOwnerRouting<T>(fn: () => T): T {
  ownerRoutingDepth += 1
  try {
    return fn()
  } finally {
    ownerRoutingDepth -= 1
  }
}

/**
 * Route a bot surface open to the window owning the bot's home (or the chat's tab window).
 * Returns false when this window owns the destination so the caller runs its local open path.
 */
export function routeBotOpen(
  bot: RoutableBotHome,
  target: BotOpenTarget,
  onResult?: (ok: boolean) => void,
  reviewId?: string
): boolean {
  if (ownerRoutingDepth > 0) {
    return false
  }
  const homeWorkspaceKey = folderWorkspaceKey(bot.folderWorkspaceId)
  if (isWorkspaceOwnedByThisWindow(homeWorkspaceKey, bot.hostId)) {
    if (target.kind !== 'chat') {
      return false
    }
    const tabId = structuredAgentSessionTabId(target.sessionId)
    if (isTabOwnedByThisWindow(homeWorkspaceKey, tabId, bot.hostId)) {
      return false
    }
  }

  const openBot = typeof window !== 'undefined' ? window.api?.ownership?.openBot : undefined
  if (!openBot) {
    return false
  }
  const ownership = window.api?.ownership
  const pdfTurn = target.kind === 'file' && target.pdfPage ? currentLinkOpenTurn() : undefined
  if (pdfTurn !== undefined && !ownership?.cancelPdfPageOpen) {
    onResult?.(false)
    return true
  }
  let superseded = false
  const unsubscribe =
    pdfTurn !== undefined
      ? subscribeLinkOpenRequests((sourceTurn) => {
          if (sourceTurn === pdfTurn) {
            unsubscribe?.()
            return
          }
          superseded = true
          unsubscribe?.()
          void ownership?.cancelPdfPageOpen?.(pdfTurn).catch(() => {})
        })
      : undefined
  const fail = (reason: unknown): void => {
    unsubscribe?.()
    if (superseded) {
      return
    }
    console.warn('[ownership] Failed to route bot open to owner window:', {
      botId: bot.id,
      targetKind: target.kind,
      reason: target.kind === 'web' ? 'delivery_failed' : reason
    })
    // Keep the sender's link error visible.
    if (
      !reviewId &&
      target.kind !== 'file' &&
      target.kind !== 'web' &&
      target.kind !== 'groupRoom'
    ) {
      routeWorkspaceSelectionToOwner(homeWorkspaceKey, bot.hostId)
    }
    onResult?.(false)
  }
  const request = {
    hostId: bot.hostId,
    homeWorkspaceKey,
    botId: bot.id,
    target,
    ...(reviewId ? { reviewId } : {})
  }
  void (pdfTurn === undefined ? openBot(request) : openBot(request, pdfTurn)).then(
    (result) => (result?.ok ? onResult?.(true) : fail('owner_rejected')),
    fail
  )
  return true
}

/** True when selecting this home stays in this window, the rule `setActiveWorktree` applies. */
export function isBotHomeOpenableHere(home: Omit<RoutableBotHome, 'id'>): boolean {
  const homeWorkspaceKey = folderWorkspaceKey(home.folderWorkspaceId)
  return (
    isCurrentTabWindowWorkspace(homeWorkspaceKey, home.hostId) ||
    isWorkspaceOwnedByThisWindow(homeWorkspaceKey, home.hostId)
  )
}

/** True when no other window can show a tab of this home: this one holds it, with no tab window. */
export function isBotHomeOnlyHere(home: Omit<RoutableBotHome, 'id'>): boolean {
  // Until main's first snapshot lands, a client with windows can't tell.
  const hasWindows = typeof window !== 'undefined' && window.api?.ownership !== undefined
  if (hasWindows && !hasWindowOwnershipSnapshotHydrated()) {
    return false
  }
  const homeWorkspaceKey = folderWorkspaceKey(home.folderWorkspaceId)
  // Both: a tab window never lists itself as split off, but the home is not its own.
  return (
    isWorkspaceOwnedByThisWindow(homeWorkspaceKey, home.hostId) &&
    splitWindowsElsewhere(homeWorkspaceKey, home.hostId).length === 0
  )
}

/** Open a group's room, or with none named the one it last showed, in the window holding its home:
 *  whether main took it, or null to open it here. */
export function routeGroupRoomToOwner(
  group: RoutableBotHome,
  roomId?: string
): Promise<boolean> | null {
  if (isBotHomeOpenableHere(group)) {
    return null
  }
  let settle: (ok: boolean) => void = () => {}
  const taken = new Promise<boolean>((resolve) => {
    settle = resolve
  })
  const target = { kind: 'groupRoom', ...(roomId ? { roomId } : {}) } as const
  return routeBotOpen(group, target, settle) ? taken : null
}

/** Raise the window showing a group's room tab: whether main did, or null when this client has no windows. */
export function raiseGroupRoomTab(
  group: Omit<RoutableBotHome, 'id'>,
  tabId: string
): Promise<boolean> | null {
  const select = typeof window !== 'undefined' ? window.api?.ownership?.select : undefined
  if (!select) {
    return null
  }
  const home = workspaceRefForRenderer(folderWorkspaceKey(group.folderWorkspaceId), group.hostId)
  return select(home, { focus: true, tabId }).then(
    (result) => result.ok,
    (error: unknown) => {
      console.warn('[ownership] Failed to select the window showing a group room:', error)
      return false
    }
  )
}

/** True when this window owns the bot's home workspace (and known Home tab) and can open it locally without awaiting cross-window routing. */
export function isBotHomeTabOwnedLocally(
  bot: RoutableBotHome & { readonly chatSessionId?: string | null }
): boolean {
  if (ownerRoutingDepth > 0) {
    return true
  }
  const homeWorkspaceKey = folderWorkspaceKey(bot.folderWorkspaceId)
  if (!isWorkspaceOwnedByThisWindow(homeWorkspaceKey, bot.hostId)) {
    return false
  }
  if (!bot.chatSessionId) {
    return true
  }
  const tabId = structuredAgentSessionTabId(bot.chatSessionId)
  return isTabOwnedByThisWindow(homeWorkspaceKey, tabId, bot.hostId)
}

/**
 * Route opening a bot's Home tab when its home workspace (or Home chat tab) is owned by another window.
 * Returns null when this window owns the home so the caller opens it locally.
 */
export async function routeBotHomeTabToOwner(
  bot: RoutableBotHome & { readonly chatSessionId?: string | null },
  resolveSessionId: () => Promise<string | null>,
  isCurrent?: () => boolean,
  options?: { readonly draft?: string; readonly itemId?: string }
): Promise<boolean | null> {
  if (isBotHomeTabOwnedLocally(bot)) {
    return null
  }
  const homeWorkspaceKey = folderWorkspaceKey(bot.folderWorkspaceId)
  const chatSessionId = bot.chatSessionId ?? (await resolveSessionId())
  if (isCurrent?.() === false) {
    return false
  }
  const draft = options?.draft && options.draft.length > 0 ? options.draft : undefined
  const itemId = options?.itemId && options.itemId.length > 0 ? options.itemId : undefined
  if (
    chatSessionId &&
    routeBotOpen(bot, {
      kind: 'chat',
      sessionId: chatSessionId,
      ...(draft ? { draft } : {}),
      ...(itemId ? { itemId } : {})
    })
  ) {
    return true
  }
  return routeWorkspaceSelectionToOwner(homeWorkspaceKey, bot.hostId)
}
