const FOCUSED_PANE_FLASH_CLASS = 'pane-focus-rim-flash'
export const FOCUSED_PANE_FLASH_MS = 1_500

const flashTimersByPane = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>()

export function flashFocusedPaneRim(paneElement: HTMLElement): void {
  const existingTimer = flashTimersByPane.get(paneElement)
  if (existingTimer) {
    clearTimeout(existingTimer)
  }

  // Remove then add to restart an in-progress rim animation on repeated clicks.
  paneElement.classList.remove(FOCUSED_PANE_FLASH_CLASS)
  void paneElement.offsetWidth
  paneElement.classList.add(FOCUSED_PANE_FLASH_CLASS)

  const timer = setTimeout(() => {
    paneElement.classList.remove(FOCUSED_PANE_FLASH_CLASS)
    flashTimersByPane.delete(paneElement)
  }, FOCUSED_PANE_FLASH_MS)
  flashTimersByPane.set(paneElement, timer)
}

// Covers a pane revealed after a settings write and a lazily loaded layer, not a later visit to the tab.
const PENDING_CHAT_PANE_FLASH_MS = 2_000
let pendingChatPaneFlash: { tabId: string; cancel: () => void } | null = null

function chatFlashTarget(host: HTMLElement): HTMLElement {
  return host.querySelector<HTMLElement>('[data-pane-card]') ?? host
}

function isOverlayPaneVisible(pane: HTMLElement): boolean {
  if (!pane.isConnected || pane.hidden) {
    return false
  }
  return typeof pane.checkVisibility === 'function' ? pane.checkVisibility() : true
}

function flashOverlayPaneRim(tabId: string, attribute: string): void {
  pendingChatPaneFlash?.cancel()
  const pane = document.querySelector<HTMLElement>(`[${attribute}="${CSS.escape(tabId)}"]`)
  if (pane && isOverlayPaneVisible(pane)) {
    flashFocusedPaneRim(chatFlashTarget(pane))
    return
  }
  const cancel = (): void => {
    if (pendingChatPaneFlash !== pending) {
      return
    }
    pendingChatPaneFlash = null
    clearTimeout(timer)
    document.removeEventListener('pointerdown', cancel, true)
  }
  const pending = { tabId, cancel }
  const timer = setTimeout(cancel, PENDING_CHAT_PANE_FLASH_MS)
  document.addEventListener('pointerdown', cancel, true)
  pendingChatPaneFlash = pending
}

/** Flashes a chat tab's pane with the same rim a terminal pane gets: now if it shows, else when it
 *  next shows, unless you click elsewhere first or it takes too long. */
export function flashChatPaneRim(tabId: string): void {
  flashOverlayPaneRim(tabId, 'data-structured-agent-session-overlay-tab-id')
}

/** Flashes a bot-group room tab's overlay pane with the same rim a chat pane gets. */
export function flashRoomPaneRim(tabId: string): void {
  flashOverlayPaneRim(tabId, 'data-room-overlay-tab-id')
}

/** A chat pane that just showed takes the flash asked for before it could show. */
export function takePendingChatPaneFlash(tabId: string, pane: HTMLElement): void {
  if (pendingChatPaneFlash?.tabId !== tabId) {
    return
  }
  pendingChatPaneFlash.cancel()
  flashFocusedPaneRim(chatFlashTarget(pane))
}
