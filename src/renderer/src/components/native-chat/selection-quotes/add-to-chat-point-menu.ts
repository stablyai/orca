// Which Add to chat target list is open at a screen point; kept apart from the menu so editors
// can open it without loading the menu's components.
import type { LaunchSource } from '../../../../../shared/telemetry/schemas/telemetry-property-schemas'
import { createListenerSet } from '../../../../../shared/collections/listener-set'

export type AddToChatSource = {
  worktreeId: string
  quote: string
  /** The workspace file the quote names, for an agent that needs its path spelled another way. */
  file?: { path: string; quoteAs: (path: string) => string }
  launchSource: LaunchSource
}

type PointMenu = AddToChatSource & { x: number; y: number }
export type OpenPointMenu = PointMenu & { returnFocus: HTMLElement | null; cancelled: boolean }

let pointMenu: OpenPointMenu | null = null
const listeners = createListenerSet()

export function setPointMenu(next: OpenPointMenu | null): void {
  pointMenu = next
  listeners.notify()
}

export function readPointMenu(): OpenPointMenu | null {
  return pointMenu
}

export const subscribePointMenu = listeners.subscribe

/** Opens the target list at a screen point, for surfaces with no menu of their own to nest it in. */
export function openAddToChatMenuAt(menu: PointMenu): void {
  const focused = document.activeElement
  setPointMenu({
    ...menu,
    returnFocus: focused instanceof HTMLElement && focused !== document.body ? focused : null,
    cancelled: false
  })
}
