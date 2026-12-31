import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import { structuredAgentSessionTabId } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { BotOpenTarget } from '../../../../../shared/window-ownership/bot-open-request'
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
  const fail = (reason: unknown): void => {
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
  void openBot({
    hostId: bot.hostId,
    homeWorkspaceKey,
    botId: bot.id,
    target,
    ...(reviewId ? { reviewId } : {})
  }).then((result) => (result?.ok ? onResult?.(true) : fail('owner_rejected')), fail)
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
  options?: { readonly draft?: string; readonly itemId?: string; readonly requireChat?: boolean }
): Promise<boolean | null> {
  if (isBotHomeTabOwnedLocally(bot)) {
    return null
  }
  const homeWorkspaceKey = folderWorkspaceKey(bot.folderWorkspaceId)
  const chatSessionId = bot.chatSessionId ?? (await resolveSessionId())
  if (isCurrent?.() === false) {
    return false
  }
  const delivery = chatSessionId && routeBotChatToOwner(bot, chatSessionId, options)
  if (delivery) {
    return options?.requireChat ? delivery : true
  }
  const selected = routeWorkspaceSelectionToOwner(homeWorkspaceKey, bot.hostId)
  return selected && !options?.requireChat
}

export const botOpenChannel = (id: string) => `orca.bot-review.${id}`

export function routeBotChatToOwner(
  bot: RoutableBotHome,
  sessionId: string,
  options?: {
    readonly draft?: string
    readonly itemId?: string
    readonly requireChat?: boolean
    readonly signal?: AbortSignal
  }
): Promise<boolean> | null {
  if (!options?.requireChat || options.draft || options.itemId) {
    const { promise, resolve } = Promise.withResolvers<boolean>()
    const target = {
      kind: 'chat' as const,
      sessionId,
      ...(options?.draft ? { draft: options.draft } : {}),
      ...(options?.itemId ? { itemId: options.itemId } : {})
    }
    return routeBotOpen(bot, target, resolve) ? promise : null
  }
  const { signal } = options
  if (isBotHomeTabOwnedLocally({ ...bot, chatSessionId: sessionId })) {
    return null
  }
  const controller = new AbortController()
  const cancel = () => controller.abort()
  const opened = routeBotOpenWithResult(bot, { kind: 'chat', sessionId }, controller.signal, () => {
    routeWorkspaceSelectionToOwner(folderWorkspaceKey(bot.folderWorkspaceId), bot.hostId)
  })
  if (!opened) {
    return null
  }
  signal?.addEventListener('abort', cancel)
  window.addEventListener('keydown', cancel, true)
  window.addEventListener('pointerdown', cancel, true)
  return opened.finally(() => {
    signal?.removeEventListener('abort', cancel)
    window.removeEventListener('keydown', cancel, true)
    window.removeEventListener('pointerdown', cancel, true)
  })
}

/** 当前窗口负责时返回 null。跨窗口请求须等接收方确认已打开。 */
export function routeBotOpenWithResult(
  owner: RoutableBotHome,
  target: BotOpenTarget,
  signal: AbortSignal,
  onRejected?: () => void
): Promise<boolean> | null {
  const id = createNonSecureContextUuid()
  const result = Promise.withResolvers<boolean>()
  const routed = routeBotOpen(
    owner,
    target,
    (ok) => {
      if (!ok && !signal.aborted) {
        result.resolve(false)
        onRejected?.()
      }
    },
    id
  )
  return routed ? waitForBotOpen(id, result, signal) : null
}

async function waitForBotOpen(
  id: string,
  result: PromiseWithResolvers<boolean>,
  signal: AbortSignal
): Promise<boolean> {
  const channel = new BroadcastChannel(botOpenChannel(id))
  const cancel = () => result.resolve(false)
  const timeout = setTimeout(cancel, 30_000)
  signal.addEventListener('abort', cancel)
  channel.onmessage = ({ data }) => {
    if (data === 'ready' && !signal.aborted) {
      channel.postMessage('open')
    }
    if (typeof data === 'boolean') {
      result.resolve(data)
    }
  }
  try {
    return await result.promise
  } finally {
    clearTimeout(timeout)
    signal.removeEventListener('abort', cancel)
    channel.postMessage('cancel')
    channel.close()
  }
}
