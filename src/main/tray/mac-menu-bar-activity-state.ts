import {
  EMPTY_MENU_BAR_ACTIVITY_SNAPSHOT,
  sameMenuBarActivitySnapshot,
  type MenuBarActivitySnapshot
} from '../../shared/tray/menu-bar-activity-types'
import { normalizeMenuBarUnreadCount, type MenuBarTitleCounts } from './mac-menu-bar-unread-title'

let currentSnapshot: MenuBarActivitySnapshot = EMPTY_MENU_BAR_ACTIVITY_SNAPSHOT
let currentCounts: MenuBarTitleCounts = { working: 0, unread: 0 }

export function getTrayActivitySnapshot(): MenuBarActivitySnapshot {
  return currentSnapshot
}

export function getTrayTitleCounts(): MenuBarTitleCounts {
  return currentCounts
}

/** Updates standalone unread count (preserving working count) and returns true if changed. */
export function updateTrayUnreadCount(count: number): boolean {
  const unread = normalizeMenuBarUnreadCount(count)
  if (currentCounts.unread === unread) {
    return false
  }
  currentCounts = { working: currentCounts.working, unread }
  return true
}

/** Updates cached snapshot and title counts; reports whether menu items or title counts changed. */
export function updateTrayActivitySnapshot(next: MenuBarActivitySnapshot): {
  menuChanged: boolean
  countsChanged: boolean
} {
  const unread = normalizeMenuBarUnreadCount(next.unreadTotal)
  const working = normalizeMenuBarUnreadCount(next.workingTotal)
  const countsChanged = currentCounts.unread !== unread || currentCounts.working !== working
  if (countsChanged) {
    currentCounts = { working, unread }
  }
  if (sameMenuBarActivitySnapshot(currentSnapshot, next)) {
    return { menuChanged: false, countsChanged }
  }
  currentSnapshot = next
  return { menuChanged: true, countsChanged }
}
