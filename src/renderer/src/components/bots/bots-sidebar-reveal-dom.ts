// Finding and flashing the Bots section's rows for "Reveal current", by the attributes each row carries.
import type { SidebarBotsRevealTarget } from '../../../../shared/sidebar-list/sidebar-reveal-target'

export const FLASH_MS = 1500
const FLASH_CLASS = 'scroll-to-current-workspace-reveal-highlight'

/** 1 the bot's or group's row, 2 a chat row, 3 a worker line. */
export function wantedDepth(target: SidebarBotsRevealTarget): 1 | 2 | 3 {
  if (target.hostDown) {
    return 1
  }
  return target.worker ? 3 : target.chatId ? 2 : 1
}

export function escapeAttribute(value: string): string {
  return typeof CSS !== 'undefined' && CSS.escape
    ? CSS.escape(value)
    : value.replace(/["\\]/g, '\\$&')
}

/** The row each depth names, inside the bot's own entry. */
export function findBotsRevealElement(
  container: HTMLElement,
  target: SidebarBotsRevealTarget,
  depth: 1 | 2 | 3
): HTMLElement | null {
  const entry = container.querySelector<HTMLElement>(
    `[data-bot-sidebar-entry="${escapeAttribute(target.entryKey)}"]`
  )
  if (!entry) {
    return null
  }
  if (depth === 3 && target.worker) {
    return entry.querySelector<HTMLElement>(
      `[data-bot-sidebar-line="${escapeAttribute(target.worker.identity)}"] [data-worktree-card-surface]`
    )
  }
  if (depth === 2 && target.chatId) {
    return entry.querySelector<HTMLElement>(
      `[data-bot-sidebar-chat="${escapeAttribute(target.chatId)}"]`
    )
  }
  return depth === 1 ? entry.querySelector<HTMLElement>('[data-worktree-card-surface]') : null
}

export function flashRevealedRow(element: HTMLElement): void {
  element.classList.remove(FLASH_CLASS)
  // Restarts the glow when the same row is revealed again.
  void element.offsetWidth
  element.classList.add(FLASH_CLASS)
  window.setTimeout(() => element.classList.remove(FLASH_CLASS), FLASH_MS)
}

export function clearRevealFlash(element: HTMLElement): void {
  element.classList.remove(FLASH_CLASS)
}

/** Puts the glow back on a row that re-rendered or remounted mid-glow (a chat opening moves its
 *  worker lines); a no-op while it still has it. */
export function keepRevealFlash(element: HTMLElement): void {
  if (!element.classList.contains(FLASH_CLASS)) {
    element.classList.add(FLASH_CLASS)
  }
}

/** Finds a group turn's assistant row by id, falling back to `${operationId}:answer` only when it
 *  is the sole assistant row (standing in for a saved reply without projected prose). */
export function findRevealedGroupTurnRow(
  root: HTMLElement | null,
  operationId: string,
  replyId: string | undefined,
  allowSynthetic: boolean
): HTMLElement | null {
  if (!root) {
    return null
  }
  const turnSelector = `[data-group-turn="${escapeAttribute(operationId)}"]`
  if (replyId) {
    const exact = root.querySelector<HTMLElement>(
      `${turnSelector} [data-native-chat-assistant-message-id="${escapeAttribute(replyId)}"]`
    )
    if (exact) {
      return exact
    }
  }
  if (!allowSynthetic) {
    return null
  }
  const syntheticId = `${operationId}:answer`
  const rows = root.querySelectorAll<HTMLElement>(
    `${turnSelector} [data-native-chat-assistant-message-id]`
  )
  return rows.length === 1 && rows[0].dataset.nativeChatAssistantMessageId === syntheticId
    ? rows[0]
    : null
}
