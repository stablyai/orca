import { useAppStore } from '@/store'

/** Shows the open bot's panel at its Home tab, where Needs you leads, and moves focus into it.
 *  Call once the bot's page is open; the panel mounts a frame or two later. */
export function revealBotHome(): void {
  const { setRightSidebarTab, setRightSidebarOpen } = useAppStore.getState()
  setRightSidebarTab('bot-activity')
  setRightSidebarOpen(true)
  let frames = 0
  const focusPanel = (): void => {
    const panel = document.querySelector<HTMLElement>('[data-bot-home-panel]')
    if (panel) {
      panel.focus({ preventScroll: true })
    } else if (++frames < 30) {
      requestAnimationFrame(focusPanel)
    }
  }
  requestAnimationFrame(focusPanel)
}
