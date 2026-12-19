// Why: Codex (and other TUIs) can briefly retitle to a shell-like OSC string
// while accepting the first PTY write; that false "agent exited" must not kick
// Chat UI to Terminal mid-send (#10098).
import { setBoundedScopeCacheEntry } from '../../../../shared/native-chat/input/composer/native-chat-scope-cache'

export const NATIVE_CHAT_EXIT_SUPPRESS_AFTER_SEND_MS = 5_000
export const NATIVE_CHAT_EXIT_SUPPRESS_PANE_CACHE_MAX = 128

const lastOptimisticSendAtByPaneKey = new Map<string, number>()
type MutableValueRef<T> = { current: T }

function pruneExpiredExitSuppressEntries(nowMs: number): void {
  for (const [paneKey, sentAt] of lastOptimisticSendAtByPaneKey) {
    if (nowMs - sentAt >= NATIVE_CHAT_EXIT_SUPPRESS_AFTER_SEND_MS) {
      lastOptimisticSendAtByPaneKey.delete(paneKey)
    }
  }
}

export function recordNativeChatOptimisticSendForExitGuard(paneKey: string, sentAt: number): void {
  if (!paneKey) {
    return
  }
  pruneExpiredExitSuppressEntries(sentAt)
  setBoundedScopeCacheEntry(
    lastOptimisticSendAtByPaneKey,
    paneKey,
    sentAt,
    NATIVE_CHAT_EXIT_SUPPRESS_PANE_CACHE_MAX
  )
}

/**
 * True while Chat UI should ignore a title-based "agent exited" handoff for this
 * pane: unconfirmed optimistic sends, or a recent send still in the grace window.
 */
export function shouldSuppressNativeChatExitForPane(
  paneKey: string,
  pendingEntriesByScopeKey: ReadonlyMap<string, readonly { sentAt: number }[]>,
  nowMs = Date.now()
): boolean {
  pruneExpiredExitSuppressEntries(nowMs)
  if (!paneKey) {
    return false
  }
  const prefix = `${paneKey}\0`
  for (const [key, entries] of pendingEntriesByScopeKey) {
    if (key.startsWith(prefix) && entries.length > 0) {
      return true
    }
  }
  const lastSentAt = lastOptimisticSendAtByPaneKey.get(paneKey)
  return lastSentAt !== undefined && nowMs - lastSentAt < NATIVE_CHAT_EXIT_SUPPRESS_AFTER_SEND_MS
}

/** Remaining grace ms for a pane after its last optimistic send (0 if none/expired). */
export function getNativeChatExitSuppressRemainingMs(paneKey: string, nowMs = Date.now()): number {
  pruneExpiredExitSuppressEntries(nowMs)
  if (!paneKey) {
    return 0
  }
  const lastSentAt = lastOptimisticSendAtByPaneKey.get(paneKey)
  if (lastSentAt === undefined) {
    return 0
  }
  return Math.max(NATIVE_CHAT_EXIT_SUPPRESS_AFTER_SEND_MS - (nowMs - lastSentAt), 0)
}

export function scheduleNativeChatExitRecheckAfterSuppression(args: {
  paneKey: string
  leafId: string
  timerRef: MutableValueRef<ReturnType<typeof setTimeout> | null>
  isChatEligibleForLeafRef: MutableValueRef<(leafId: string) => boolean>
  onAgentExitedRef: MutableValueRef<(leafId: string) => void>
}): void {
  const { paneKey, leafId, timerRef, isChatEligibleForLeafRef, onAgentExitedRef } = args
  if (timerRef.current) {
    clearTimeout(timerRef.current)
  }
  const remainingMs = Math.max(
    1,
    getNativeChatExitSuppressRemainingMs(paneKey) || NATIVE_CHAT_EXIT_SUPPRESS_AFTER_SEND_MS
  )
  timerRef.current = setTimeout(() => {
    timerRef.current = null
    // Why: a recovered agent must not receive a stale delayed exit route.
    if (isChatEligibleForLeafRef.current(leafId)) {
      return
    }
    onAgentExitedRef.current(leafId)
  }, remainingMs)
}

export function clearNativeChatExitSuppressForTests(): void {
  lastOptimisticSendAtByPaneKey.clear()
}
