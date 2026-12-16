import { BrowserWindow, webContents } from 'electron'
import type {
  AppMenuActivation,
  AppMenuSnapshot,
  AppMenuSnapshotItem
} from '../../shared/app-lifecycle/windows/app-menu-snapshot'

const menuGenerations = new WeakMap<Electron.Menu, number>()
let nextGeneration = 1

// Rebuilds replace the Menu object, so its identity is the snapshot generation.
function menuGeneration(menu: Electron.Menu): number {
  let generation = menuGenerations.get(menu)
  if (generation === undefined) {
    generation = nextGeneration++
    menuGenerations.set(menu, generation)
  }
  return generation
}

type RoleAcceleratorMenuItem = Electron.MenuItem & {
  // Electron sets this on every MenuItem but leaves it out of the typings.
  getDefaultRoleAccelerator?: () => Electron.Accelerator | undefined
}

function displayAccelerator(item: RoleAcceleratorMenuItem): string | null {
  const accelerator = item.accelerator ?? item.getDefaultRoleAccelerator?.()
  return accelerator
    ? accelerator.replace(/\b(CommandOrControl|CmdOrCtrl|Control)\b/g, 'Ctrl')
    : null
}

export function snapshotAppMenu(menu: Electron.Menu): AppMenuSnapshot {
  return { generation: menuGeneration(menu), items: snapshotItems(menu) }
}

function snapshotItems(menu: Electron.Menu): AppMenuSnapshotItem[] {
  return menu.items
    .filter((item) => item.visible)
    .map((item): AppMenuSnapshotItem => {
      if (item.type === 'separator') {
        return { type: 'separator' }
      }
      const type =
        item.type === 'checkbox' || item.type === 'radio' || item.type === 'submenu'
          ? item.type
          : 'normal'
      return {
        type: item.submenu ? 'submenu' : type,
        label: item.label,
        enabled: item.enabled,
        checked: item.checked,
        accelerator: displayAccelerator(item),
        ...(item.submenu ? { submenu: snapshotItems(item.submenu) } : {})
      }
    })
}

function resolveItem(menu: Electron.Menu, path: readonly number[]): Electron.MenuItem | null {
  let items = menu.items
  let item: Electron.MenuItem | undefined
  for (const index of path) {
    // Indexes count visible items only, matching the snapshot.
    item = items.filter((candidate) => candidate.visible)[index]
    if (!item) {
      return null
    }
    items = item.submenu?.items ?? []
  }
  return item ?? null
}

/**
 * Runs the item exactly as a native menu click would, including roles (undo, cut, about…).
 * Menu handlers act on the focused window (paste, move tab…), so only the focused initiating window may activate.
 */
export function activateAppMenuItem(
  menu: Electron.Menu,
  activation: AppMenuActivation,
  window: Electron.BrowserWindow
): void {
  if (
    // Only the Windows/Linux titlebar renders this menu; macOS keeps the native menu bar.
    process.platform === 'darwin' ||
    !Array.isArray(activation?.path) ||
    !activation.path.every(Number.isInteger) ||
    activation.generation !== menuGeneration(menu) ||
    BrowserWindow.getFocusedWindow() !== window
  ) {
    return
  }
  const item = resolveItem(menu, activation.path)
  if (!item || item.submenu || !item.enabled || item.label !== activation.label) {
    return
  }
  // Edit items prefer the focused WebContents; keep renderer-chosen Paste off embedded guest pages.
  if (webContents.getFocusedWebContents() !== window.webContents) {
    window.webContents.focus()
  }
  // No modifiers: renderer-supplied ones could pick exceptional variants (prerelease update checks).
  const event = { triggeredByAccelerator: false }
  item.click(event, window, window.webContents)
}
