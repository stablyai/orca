const UNIFIED_FLASH_CLASS = 'unified-pane-focus-rim-flash'
const FOCUSED_PANE_FLASH_CLASS = 'pane-focus-rim-flash'
const PREVIEW_FLASH_CLASS = 'pane-preview-flash'
const FOCUSED_PANE_FLASH_MS = 1_500

const flashTimersByPane = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>()

export function flashFocusedPaneRim(
  paneElement: HTMLElement,
  source: 'default' | 'preview' = 'default'
): void {
  const existingTimer = flashTimersByPane.get(paneElement)
  if (existingTimer) {
    clearTimeout(existingTimer)
  }

  const unified = Boolean(paneElement.closest('[data-unified-sidebar]'))
  const flashClass =
    source === 'preview'
      ? PREVIEW_FLASH_CLASS
      : unified
        ? UNIFIED_FLASH_CLASS
        : FOCUSED_PANE_FLASH_CLASS
  // Remove then add to restart an in-progress rim animation on repeated clicks.
  paneElement.classList.remove(FOCUSED_PANE_FLASH_CLASS, UNIFIED_FLASH_CLASS, PREVIEW_FLASH_CLASS)
  void paneElement.offsetWidth
  paneElement.classList.add(flashClass)

  const timer = setTimeout(
    () => {
      paneElement.classList.remove(flashClass)
      flashTimersByPane.delete(paneElement)
    },
    source === 'preview' ? 1000 : unified ? 700 : FOCUSED_PANE_FLASH_MS
  )
  flashTimersByPane.set(paneElement, timer)
}

// Covers a pane revealed after a settings write and a lazily loaded layer, not a later visit to the tab.
const PENDING_CHAT_PANE_FLASH_MS = 2_000
let pendingChatPaneFlash: { tabId: string; cancel: () => void } | null = null

function chatFlashTarget(host: HTMLElement): HTMLElement {
  return host.querySelector<HTMLElement>('[data-pane-card]') ?? host
}

/** Flashes a chat tab's pane with the same rim a terminal pane gets: now if it shows, else when it
 *  next shows, unless you click elsewhere first or it takes too long. */
export function flashChatPaneRim(tabId: string): void {
  pendingChatPaneFlash?.cancel()
  const pane = document.querySelector<HTMLElement>(
    `[data-structured-agent-session-overlay-tab-id="${CSS.escape(tabId)}"]`
  )
  if (pane?.checkVisibility()) {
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

/** A chat pane that just showed takes the flash asked for before it could show. */
export function takePendingChatPaneFlash(tabId: string, pane: HTMLElement): void {
  if (pendingChatPaneFlash?.tabId !== tabId) {
    return
  }
  pendingChatPaneFlash.cancel()
  flashFocusedPaneRim(chatFlashTarget(pane))
}
