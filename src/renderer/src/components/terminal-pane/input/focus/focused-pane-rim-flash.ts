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

// A chat in a workspace not shown yet mounts its pane a frame or two after activation.
const CHAT_PANE_FLASH_MAX_FRAMES = 4
let pendingChatPaneFlashFrameId: number | null = null

/** Flashes a chat tab's pane with the same rim a terminal pane gets; nothing when it never mounts. */
export function flashChatPaneRim(tabId: string): void {
  if (pendingChatPaneFlashFrameId !== null) {
    cancelAnimationFrame(pendingChatPaneFlashFrameId)
  }
  let framesLeft = CHAT_PANE_FLASH_MAX_FRAMES
  const attempt = (): void => {
    pendingChatPaneFlashFrameId = null
    const pane = document.querySelector<HTMLElement>(
      `[data-structured-agent-session-overlay-tab-id="${CSS.escape(tabId)}"]`
    )
    if (pane) {
      flashFocusedPaneRim(pane)
    } else if (--framesLeft > 0) {
      pendingChatPaneFlashFrameId = requestAnimationFrame(attempt)
    }
  }
  pendingChatPaneFlashFrameId = requestAnimationFrame(attempt)
}
