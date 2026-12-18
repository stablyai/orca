// A folded folder's "needs you" mark jumps to that member: opens its folder, scrolls to it, flashes it.
import { findBotsRevealElement, flashRevealedRow } from './bots-sidebar-reveal-dom'
import { revealBotSidebarRow } from './reveal-bot-sidebar-row'

const FIND_FRAMES = 60

export function jumpToBotSidebarEntry(
  sidebarKey: string,
  getList: () => HTMLElement | null = () =>
    document.querySelector<HTMLElement>('[data-bot-sidebar-list]')
): void {
  revealBotSidebarRow({ sidebarKey, isCurrent: () => true, focusName: false, getList })
  // The reveal opens the folder and scrolls; the row mounts a frame or more later.
  let frames = 0
  const flashWhenListed = (): void => {
    const list = getList()
    const row = list ? findBotsRevealElement(list, { entryKey: sidebarKey }, 1) : null
    if (row) {
      flashRevealedRow(row)
    } else if (frames++ < FIND_FRAMES) {
      requestAnimationFrame(flashWhenListed)
    }
  }
  requestAnimationFrame(flashWhenListed)
}
