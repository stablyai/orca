import {
  BACKEND_SYSTEM_APPEARANCE_NOTIFY_CHANNEL,
  BACKEND_WINDOW_FOCUSED_NOTIFY_CHANNEL
} from '#shared/backend/backend-control-lane'
import type { RuntimeSystemAppearancePort } from '../host/runtime-desktop-host-ports'
import type { Store } from '../persistence/loading-store/store'
import type { BackendCoreIpcHost } from './backend-core-ipc-host'

export function createBackendAppearance(
  registrar: BackendCoreIpcHost['registrar'],
  initialDark: boolean
): RuntimeSystemAppearancePort {
  let dark = initialDark
  const listeners = new Set<() => void>()
  registrar.on(BACKEND_SYSTEM_APPEARANCE_NOTIFY_CHANNEL, (_event, next: unknown) => {
    if (typeof next === 'boolean' && next !== dark) {
      dark = next
      for (const listener of listeners) {
        listener()
      }
    }
  })
  return {
    prefersDark: () => dark,
    onUpdated(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }
  }
}

export function startBackendThemeSync(
  appearance: RuntimeSystemAppearancePort,
  registrar: BackendCoreIpcHost['registrar'],
  store: Store,
  userDataPath: string,
  lifetime: AbortSignal
): void {
  void import('../claude/theme-sync/claude-code-theme-sync-schedule')
    .then(({ startClaudeCodeThemeSync }) => {
      if (!lifetime.aborted) {
        startClaudeCodeThemeSync({
          getSettings: () => store.getSettings(),
          onSettingsChanged: (listener) => store.onSettingsChanged(listener),
          systemPrefersDark: appearance.prefersDark,
          onSystemThemeChanged: appearance.onUpdated,
          onAppFocused: (listener) => registrar.on(BACKEND_WINDOW_FOCUSED_NOTIFY_CHANNEL, listener),
          userDataPath
        })
      }
    })
    .catch((error: unknown) =>
      console.warn('[claude] Could not load Claude Code theme sync:', error)
    )
  if (process.platform === 'linux') {
    void import('../theme/external-palette-watcher').then(
      ({ startLinuxExternalPaletteWatcher }) => {
        if (!lifetime.aborted) {
          const { dispose } = startLinuxExternalPaletteWatcher(store)
          lifetime.addEventListener('abort', dispose, { once: true })
        }
      }
    )
  }
}
