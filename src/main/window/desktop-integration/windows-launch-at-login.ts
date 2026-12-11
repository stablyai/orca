import { START_MINIMIZED_ARG } from '../../../shared/app-lifecycle/launch/start-minimized-argv'

export type ElectronLoginItemsAdapter = {
  getLoginItemSettings: (
    options?: Electron.LoginItemSettingsOptions
  ) => Partial<Electron.LoginItemSettings> & { openAtLogin: boolean }
  setLoginItemSettings: (settings: Electron.Settings) => void
}

export function getWindowsLaunchAtLogin(
  execPath: string,
  electronLoginItems: ElectronLoginItemsAdapter
): { openAtLogin: boolean; startMinimized: boolean } {
  // Electron's Windows openAtLogin checks exact args; query both normal and minimized variants.
  const normal = electronLoginItems.getLoginItemSettings({ path: execPath, args: [] })
  const minimized = electronLoginItems.getLoginItemSettings({
    path: execPath,
    args: [START_MINIMIZED_ARG]
  })
  if (minimized.openAtLogin) {
    return { openAtLogin: true, startMinimized: true }
  }
  if (normal.openAtLogin) {
    return { openAtLogin: true, startMinimized: false }
  }
  if (normal.executableWillLaunchAtLogin || minimized.executableWillLaunchAtLogin) {
    const launchItems = [...(minimized.launchItems ?? []), ...(normal.launchItems ?? [])]
    const hasMinimized = launchItems.some(
      (item) => item.enabled && item.args.includes(START_MINIMIZED_ARG)
    )
    return { openAtLogin: true, startMinimized: hasMinimized }
  }
  return { openAtLogin: false, startMinimized: false }
}

export function setWindowsLaunchAtLogin(
  execPath: string,
  electronLoginItems: ElectronLoginItemsAdapter,
  openAtLogin: boolean,
  startMinimized: boolean
): void {
  if (!openAtLogin) {
    const current = electronLoginItems.getLoginItemSettings({ path: execPath, args: [] })
    const removals: { args: string[]; name?: string }[] = [
      { args: [] },
      { args: [START_MINIMIZED_ARG] }
    ]
    const seen = new Set(removals.map((entry) => JSON.stringify([entry.name ?? '', entry.args])))
    for (const item of current.launchItems ?? []) {
      if (item.scope !== 'user') {
        continue
      }
      const key = JSON.stringify([item.name ?? '', item.args])
      if (!seen.has(key)) {
        seen.add(key)
        removals.push({ args: item.args, ...(item.name ? { name: item.name } : {}) })
      }
    }
    for (const entry of removals) {
      electronLoginItems.setLoginItemSettings({
        openAtLogin: false,
        path: execPath,
        args: entry.args,
        ...(entry.name ? { name: entry.name } : {})
      })
    }
    return
  }

  const nextArgs = startMinimized ? [START_MINIMIZED_ARG] : []
  const staleArgs = startMinimized ? [] : [START_MINIMIZED_ARG]
  electronLoginItems.setLoginItemSettings({
    openAtLogin: false,
    path: execPath,
    args: staleArgs
  })
  electronLoginItems.setLoginItemSettings({
    openAtLogin: true,
    enabled: true,
    path: execPath,
    args: nextArgs
  })
}
