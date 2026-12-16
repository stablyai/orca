import type {
  AppMenuActivation,
  AppMenuSnapshotItem
} from '../../shared/app-lifecycle/windows/app-menu-snapshot'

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

export function snapshotAppMenu(menu: Electron.Menu): AppMenuSnapshotItem[] {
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
        ...(item.submenu ? { submenu: snapshotAppMenu(item.submenu) } : {})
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

/** Runs the item exactly as a native menu click would, including roles (undo, cut, about…). */
export function activateAppMenuItem(
  menu: Electron.Menu,
  activation: AppMenuActivation,
  window: Electron.BrowserWindow
): void {
  if (!Array.isArray(activation?.path) || !activation.path.every(Number.isInteger)) {
    return
  }
  const item = resolveItem(menu, activation.path)
  if (!item || item.submenu || !item.enabled || item.label !== activation.label) {
    return
  }
  const event = {
    triggeredByAccelerator: false,
    shiftKey: activation.shiftKey === true,
    ctrlKey: activation.ctrlKey === true,
    altKey: activation.altKey === true,
    metaKey: activation.metaKey === true
  }
  item.click(event, window, window.webContents)
}
