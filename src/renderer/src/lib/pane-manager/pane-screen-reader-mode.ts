import type { Terminal } from '@xterm/xterm'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'

type ScreenReaderModePreference = GlobalSettings['terminalScreenReaderMode']

type PaneSource = () => Iterable<Terminal>

type AccessibilitySupportApi = {
  isAccessibilitySupportEnabled: () => Promise<boolean>
  onAccessibilitySupportChanged: (callback: (enabled: boolean) => void) => () => void
}

export function resolveScreenReaderMode(
  preference: unknown,
  accessibilitySupportEnabled: boolean
): boolean {
  if (preference === 'on') {
    return true
  }
  if (preference === 'off') {
    return false
  }
  return accessibilitySupportEnabled
}

// New splits read the resolved mode before their host effects run.
let preference: ScreenReaderModePreference = 'auto'
let accessibilitySupportEnabled = false

const sources = new Set<PaneSource>()
let release: (() => void) | null = null

export function isScreenReaderModeEnabled(): boolean {
  return resolveScreenReaderMode(preference, accessibilitySupportEnabled)
}

export function applyScreenReaderMode(terminals: Iterable<Terminal>, enabled: boolean): void {
  for (const terminal of terminals) {
    if (terminal.options.screenReaderMode !== enabled) {
      terminal.options.screenReaderMode = enabled
    }
  }
}

function publish(): void {
  const enabled = isScreenReaderModeEnabled()
  for (const source of sources) {
    applyScreenReaderMode(source(), enabled)
  }
}

export function setScreenReaderModePreference(next: ScreenReaderModePreference | undefined): void {
  const resolved = next ?? 'auto'
  if (resolved === preference) {
    return
  }
  preference = resolved
  publish()
}

export function watchScreenReaderMode(
  source: PaneSource,
  ui: Partial<AccessibilitySupportApi> | undefined
): () => void {
  sources.add(source)
  applyScreenReaderMode(source(), isScreenReaderModeEnabled())
  if (!release && ui?.onAccessibilitySupportChanged && ui.isAccessibilitySupportEnabled) {
    let cancelled = false
    let pushed = false
    const unsubscribe = ui.onAccessibilitySupportChanged((enabled) => {
      pushed = true
      accessibilitySupportEnabled = enabled
      publish()
    })
    // A pushed transition supersedes the in-flight initial read.
    void ui.isAccessibilitySupportEnabled().then(
      (enabled) => {
        if (cancelled || pushed) {
          return
        }
        accessibilitySupportEnabled = enabled
        publish()
      },
      // A closing window can reject the seed; later events still update the panes.
      () => undefined
    )
    release = (): void => {
      cancelled = true
      unsubscribe()
    }
  }
  return (): void => {
    sources.delete(source)
    if (sources.size === 0) {
      release?.()
      release = null
      accessibilitySupportEnabled = false
    }
  }
}
