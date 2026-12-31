/** #49559: the launch connect's schedule and the per-host "Connect on launch" switch's IPC. */
import { app, BrowserWindow, type IpcMain } from 'electron'
import { isHiddenHelperContents } from '../../browser/hidden-helper-window'
import { runAfterFirstWindowShown } from '../../startup/main-window/first-window-deferral'
import { setWslHostConnectOnLaunch } from '#shared/remote-runtime/host-store/runtime-environment-wsl-host-store'
import { readWslHostRecordsQuietly } from '../../wsl/host-lifecycle/wsl-host-connection-record'
import type { WslHostService } from '../../wsl/host-lifecycle/wsl-host-service'
import { readFakeWslHostsConfig } from '../../wsl/host-lifecycle/wsl-host-e2e-fake-connector'
import { mainWindowWebContents } from '../../window/app-window-registry'
import { checkEveryWslMoveDistro } from './wsl-move-orchestrator-start'
import { pruneUnwantedReasks } from '../preflight/wsl-renderer-reask-deferrals'
import {
  createWslFocusRecheck,
  recheckStoppedWslDistros,
  type WslStoppedDistroRecheck
} from '../../wsl/host-lifecycle/wsl-stopped-distro-recheck'

// Headless serve and a window that never shows still get their launch connect.
const LAUNCH_CONNECT_FALLBACK_MS = 15_000

/**
 * Runs `task` once the first app window has painted. The main window usually exists before the
 * WSL handlers register, so its `browser-window-created` has already fired.
 */
export function runAfterFirstAppWindowPaint(task: () => void, fallbackMs: number): void {
  const windows = BrowserWindow.getAllWindows().filter(
    (window) => !window.isDestroyed() && !isHiddenHelperContents(window.webContents)
  )
  if (windows.length === 0) {
    runAfterFirstWindowShown(task, fallbackMs)
    return
  }
  let ran = false
  const run = (): void => {
    if (!ran) {
      ran = true
      clearTimeout(fallback)
      setImmediate(task)
    }
  }
  const fallback = setTimeout(run, fallbackMs)
  fallback.unref?.()
  if (windows.some((window) => window.isVisible())) {
    run()
    return
  }
  for (const window of windows) {
    window.once('ready-to-show', run)
    window.once('show', run)
  }
}

/** Adopts the holders, then connects at launch off the startup path, once the first window painted. */
export function startWslHostServiceThenLaunchConnect(
  service: WslHostService,
  recheck: WslStoppedDistroRecheck = recheckStoppedWslDistros,
  focusRecheck: () => Promise<void> = createWslFocusRecheck(recheck, {
    pruneReadWaits: pruneUnwantedReasks
  })
): void {
  const started = service.start()
  void started.catch((error: unknown) => {
    console.warn('[wsl-hosts] Could not adopt WSL distro holders:', error)
  })
  // The e2e fake's distros aren't WSL's; its suites start their hosts themselves.
  if (import.meta.env.MODE === 'e2e' && readFakeWslHostsConfig()) {
    return
  }
  // A distro started from a Windows shell tells Orca nothing; returning to Orca re-reads it.
  app.on('browser-window-focus', () => void focusRecheck().catch(() => {}))
  void started
    .catch(() => {})
    .then(() =>
      runAfterFirstAppWindowPaint(() => {
        void service
          .connectRunningHostsAtLaunch()
          .catch((error: unknown) => {
            console.warn('[wsl-hosts] Could not connect WSL hosts at launch:', error)
          })
          .finally(() => mainWindowWebContents() && checkEveryWslMoveDistro())
      }, LAUNCH_CONNECT_FALLBACK_MS)
    )
}

export function registerWslHostLaunchHandlers(
  handle: IpcMain['handle'],
  getUserDataPath: () => string
): void {
  // Absent means on: only a stored false turns a host off.
  handle('wslHosts:getConnectOnLaunch', async (): Promise<Record<string, boolean>> => {
    const records = await readWslHostRecordsQuietly(getUserDataPath())
    return Object.fromEntries(
      records.map((record) => [record.environmentId, record.connectOnLaunch !== false])
    )
  })
  handle(
    'wslHosts:setConnectOnLaunch',
    async (_event, request: { environmentId?: unknown; enabled?: unknown }): Promise<void> => {
      if (typeof request?.environmentId !== 'string' || typeof request.enabled !== 'boolean') {
        throw new Error('Invalid Connect on launch request.')
      }
      await setWslHostConnectOnLaunch(getUserDataPath(), request.environmentId, request.enabled)
    }
  )
}
