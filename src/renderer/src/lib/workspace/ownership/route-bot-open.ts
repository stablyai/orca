import { structuredAgentSessionTabId } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { BotOpenTarget } from '../../../../../shared/window-ownership/bot-open-request'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import {
  isTabOwnedByThisWindow,
  isWorkspaceOwnedByThisWindow,
  routeWorkspaceSelectionToOwner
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
  fallbackToWorkspace = true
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
  const fail = (reason: unknown): void => {
    console.warn('[ownership] Failed to route bot open to owner window:', {
      botId: bot.id,
      targetKind: target.kind,
      reason: target.kind === 'web' ? 'delivery_failed' : reason
    })
    // Keep the sender's link error visible.
    if (fallbackToWorkspace && target.kind !== 'file' && target.kind !== 'web') {
      routeWorkspaceSelectionToOwner(homeWorkspaceKey, bot.hostId)
    }
    onResult?.(false)
  }
  void openBot({ hostId: bot.hostId, homeWorkspaceKey, botId: bot.id, target }).then(
    (result) => (result?.ok ? onResult?.(true) : fail('owner_rejected')),
    fail
  )
  return true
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
  options?: { readonly draft?: string; readonly itemId?: string; readonly requireHome?: boolean }
): Promise<boolean | null> {
  if (isBotHomeTabOwnedLocally(bot)) {
    return null
  }
  const homeWorkspaceKey = folderWorkspaceKey(bot.folderWorkspaceId)
  const chatSessionId = bot.chatSessionId ?? (await resolveSessionId())
  if (isCurrent?.() === false) {
    return false
  }
  if (isBotHomeTabOwnedLocally({ ...bot, chatSessionId })) {
    return null
  }
  const draft = options?.draft && options.draft.length > 0 ? options.draft : undefined
  const itemId = options?.itemId && options.itemId.length > 0 ? options.itemId : undefined
  if (chatSessionId) {
    const target: BotOpenTarget = {
      kind: 'chat',
      sessionId: chatSessionId,
      ...(draft ? { draft } : {}),
      ...(itemId ? { itemId } : {})
    }
    if (options?.requireHome) {
      const result = Promise.withResolvers<boolean>()
      if (routeBotOpen(bot, target, result.resolve, false)) {
        return (await result.promise) && isCurrent?.() !== false
      }
    } else if (routeBotOpen(bot, target)) {
      return true
    }
  }
  return !options?.requireHome && routeWorkspaceSelectionToOwner(homeWorkspaceKey, bot.hostId)
}
