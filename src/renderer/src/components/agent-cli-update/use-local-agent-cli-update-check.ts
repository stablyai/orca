import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { useEffect } from 'react'
import { selectAgentCliMode } from '@/store/slices/runtime-host-updates/select-agent-cli-mode'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'

const LOCAL_TARGET = { kind: 'local' } as const
// Defer background CLI update probes past initial launch so they do not spike startup memory/CPU.
const STARTUP_CHECK_DELAY_MS = 15_000
// Matches the host's hourly release cache so long-running windows discover new CLIs without restart.
const PERIODIC_CHECK_INTERVAL_MS = 60 * 60_000

/** Checks this computer's CLIs shortly after launch and hourly while visible, apart from the status bar so a hidden bar can't skip it; other hosts are checked when a chat starts or its model picker opens. */
export function useLocalAgentCliUpdateCheck(): void {
  const settingsLoaded = useAppStoreKey('settings', (settings) => settings !== null)
  const mode = useAppStore(selectAgentCliMode)
  const enabled = mode !== 'off'
  const auto = mode === 'auto' && !isPairedWebClientWindow()
  useEffect(() => {
    if (auto && window.api?.agentCliAutoUpdate) {
      return appStoreActions.followAgentCliAutoUpdate()
    }
    return undefined
  }, [auto])
  const checkAgentCliUpdates = appStoreActions.checkAgentCliUpdates
  const clearAgentCliUpdates = appStoreActions.clearAgentCliUpdates
  useEffect(() => {
    if (!settingsLoaded) {
      return
    }
    if (!enabled) {
      clearAgentCliUpdates()
      return
    }
    let stopInterval: (() => void) | null = null
    const timer = window.setTimeout(() => {
      stopInterval = installWindowVisibilityInterval({
        run: () => {
          void checkAgentCliUpdates(LOCAL_TARGET)
        },
        intervalMs: PERIODIC_CHECK_INTERVAL_MS
      })
    }, STARTUP_CHECK_DELAY_MS)
    return () => {
      window.clearTimeout(timer)
      stopInterval?.()
    }
  }, [checkAgentCliUpdates, clearAgentCliUpdates, enabled, settingsLoaded])
}
