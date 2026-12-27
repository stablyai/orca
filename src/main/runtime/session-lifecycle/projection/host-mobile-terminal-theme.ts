import type { RuntimeMobileTerminalTheme } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type {
  RuntimeMobileSessionTabsResult,
  RuntimeMobileSessionTabsSnapshot
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  resolveMobileTerminalTheme,
  type MobileTerminalThemeSettings
} from '../../../../shared/terminal-themes/mobile-terminal-theme'
import type { RuntimeStore } from '../../construction/runtime-store-contract'

// The store contract names only what the runtime reads; the real store holds every setting.
type RuntimeSettings = ReturnType<RuntimeStore['getSettings']>

function hasTerminalPalette(
  settings: RuntimeSettings | undefined
): settings is RuntimeSettings & MobileTerminalThemeSettings {
  return (
    settings !== undefined &&
    'theme' in settings &&
    typeof settings.theme === 'string' &&
    'terminalThemeDark' in settings &&
    typeof settings.terminalThemeDark === 'string' &&
    'terminalThemeLight' in settings &&
    typeof settings.terminalThemeLight === 'string' &&
    'terminalUseSeparateLightTheme' in settings &&
    typeof settings.terminalUseSeparateLightTheme === 'boolean'
  )
}

export type HostMobileTerminalTheme = {
  read: () => RuntimeMobileTerminalTheme | undefined
  /** A desktop host's OS appearance, for the `system` theme; re-sends rows when it changes. */
  followSystemAppearance: (
    prefersDark: () => boolean,
    onUpdated: (changed: () => void) => void
  ) => void
}

/** The phone palette from this host's saved settings, for terminal rows main writes or no window themed.
 *  `system` reads as dark unless a desktop gives its OS appearance, as this host's OSC 10/11 replies do
 *  when no window answers. Phones keep the palette of the last frame, so a palette change re-sends the rows. */
export function hostMobileTerminalTheme(
  store: Pick<RuntimeStore, 'getSettings' | 'onSettingsChanged'> | null,
  onChanged: () => void
): HostMobileTerminalTheme {
  let prefersDark = (): boolean => true
  let cachedSettings: unknown
  let cachedDark: boolean | null = null
  let cached: RuntimeMobileTerminalTheme | undefined
  const read = (): RuntimeMobileTerminalTheme | undefined => {
    const settings = store?.getSettings?.()
    const dark = prefersDark()
    if (settings !== cachedSettings || dark !== cachedDark) {
      cachedSettings = settings
      cachedDark = dark
      cached = hasTerminalPalette(settings) ? resolveMobileTerminalTheme(settings, dark) : undefined
    }
    return cached
  }
  let published = JSON.stringify(read() ?? null)
  const recheck = (): void => {
    const next = JSON.stringify(read() ?? null)
    if (next !== published) {
      published = next
      onChanged()
    }
  }
  store?.onSettingsChanged?.(recheck)
  return {
    read,
    followSystemAppearance: (reader, onUpdated) => {
      prefersDark = reader
      recheck()
      onUpdated(recheck)
    }
  }
}

/** True when at least one terminal row in the snapshot falls back to the host's own palette. */
export function snapshotUsesHostMobileTerminalTheme(
  snapshot: RuntimeMobileSessionTabsSnapshot
): boolean {
  return snapshot.tabs.some((tab) => tab.type === 'terminal' && !tab.terminalTheme)
}

/** Re-send only workspaces with an unthemed terminal row, skipping listeners-empty hosts and workspace activity rescans. */
export function notifyHostMobileTerminalThemeSnapshots(
  hasListeners: boolean,
  snapshots: Iterable<RuntimeMobileSessionTabsSnapshot>,
  createDelivery: () => (result: RuntimeMobileSessionTabsResult, sequence: number) => void,
  project: (snapshot: RuntimeMobileSessionTabsSnapshot) => RuntimeMobileSessionTabsResult,
  nextSequence: () => number
): void {
  if (!hasListeners) {
    return
  }
  let deliver: ((result: RuntimeMobileSessionTabsResult, sequence: number) => void) | null = null
  for (const snapshot of snapshots) {
    if (snapshotUsesHostMobileTerminalTheme(snapshot)) {
      deliver ??= createDelivery()
      deliver(project(snapshot), nextSequence())
    }
  }
}
