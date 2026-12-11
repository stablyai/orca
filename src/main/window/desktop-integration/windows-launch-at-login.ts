import { START_MINIMIZED_ARG } from '../../../shared/app-lifecycle/launch/start-minimized-argv'
import type { AppLaunchAtLoginNotice } from '../../../shared/app-lifecycle/launch/launch-at-login-types'

export type ElectronLoginItemsAdapter = {
  getLoginItemSettings: (
    options?: Electron.LoginItemSettingsOptions
  ) => Partial<Electron.LoginItemSettings> & { openAtLogin: boolean }
  setLoginItemSettings: (settings: Electron.Settings) => void
}

export function getWindowsLaunchAtLogin(
  execPath: string,
  electronLoginItems: ElectronLoginItemsAdapter
): { openAtLogin: boolean; startMinimized: boolean; notice?: AppLaunchAtLoginNotice } {
  const settings = electronLoginItems.getLoginItemSettings({ path: execPath, args: [] })
  const approved = (settings.launchItems ?? []).filter((item) => item.enabled)
  const openAtLogin = settings.executableWillLaunchAtLogin === true
  const minimizedCount = approved.filter((item) => item.args.includes(START_MINIMIZED_ARG)).length
  const notice = approved.some((item) => item.scope === 'machine')
    ? 'managed-by-system'
    : minimizedCount > 0 && minimizedCount < approved.length
      ? 'conflicting-entries'
      : undefined
  return {
    openAtLogin,
    startMinimized: openAtLogin && approved.length > 0 && minimizedCount === approved.length,
    ...(notice ? { notice } : {})
  }
}

export function setWindowsLaunchAtLogin(
  execPath: string,
  electronLoginItems: ElectronLoginItemsAdapter,
  openAtLogin: boolean,
  startMinimized: boolean
): void {
  const current = electronLoginItems.getLoginItemSettings({ path: execPath, args: [] })
  if (current.launchItems?.some((item) => item.scope === 'machine' && item.enabled)) {
    throw new Error('Login startup is managed by an administrator.')
  }
  // Different executable paths must never share a Run value name.
  const name = `Orca launch at login: ${execPath}`
  if (openAtLogin) {
    const args = startMinimized ? [START_MINIMIZED_ARG] : []
    electronLoginItems.setLoginItemSettings({
      openAtLogin: true,
      enabled: true,
      name,
      path: execPath,
      args
    })
    const written = electronLoginItems.getLoginItemSettings({ path: execPath, args })
    const registered = written.launchItems?.some(
      (item) =>
        item.scope === 'user' &&
        item.name.toLowerCase() === name.toLowerCase() &&
        item.enabled &&
        item.args.length === args.length &&
        item.args.every((value, index) => value === args[index])
    )
    if (!registered) {
      throw new Error('Could not register launch at login.')
    }
  }
  for (const item of current.launchItems ?? []) {
    if (item.scope !== 'user' || (openAtLogin && item.name.toLowerCase() === name.toLowerCase())) {
      continue
    }
    electronLoginItems.setLoginItemSettings({ openAtLogin: false, name: item.name })
  }
  const after = getWindowsLaunchAtLogin(execPath, electronLoginItems)
  if (
    after.openAtLogin !== openAtLogin ||
    after.startMinimized !== (openAtLogin && startMinimized)
  ) {
    throw new Error('Could not update launch at login.')
  }
}
