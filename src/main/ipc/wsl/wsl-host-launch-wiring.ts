/** #49559: the launch connect's schedule and the per-host "Connect on launch" switch's IPC. */
import type { IpcMain } from 'electron'
import { setWslHostConnectOnLaunch } from '#shared/remote-runtime/host-store/runtime-environment-wsl-host-store'
import { hasLiveFullWindowOrFallback } from '../../host/full-window-broadcast-port'
import { readWslHostRecordsQuietly } from '../../wsl/host-lifecycle/connecting/wsl-host-connection-record'
import type { WslHostService } from '../../wsl/host-lifecycle/wsl-host-service'
import { readFakeWslHostsConfig } from '../../wsl/host-lifecycle/connecting/wsl-host-e2e-fake-connector'
import { checkEveryWslMoveDistro } from './wsl-move-orchestrator-start'
import { pruneUnwantedReasks } from '../preflight/wsl-renderer-reask-deferrals'
import {
  createWslFocusRecheck,
  recheckStoppedWslDistros
} from '../../wsl/host-lifecycle/connecting/wsl-stopped-distro-recheck'

/** Adopts the holders, then connects at launch off the startup path, once the first window painted. */
export function startWslHostServiceThenLaunchConnect(
  service: WslHostService,
  afterPaint: (task: () => void) => void,
  onFocus?: (recheck: () => Promise<void>) => void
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
  onFocus?.(
    createWslFocusRecheck(recheckStoppedWslDistros, { pruneReadWaits: pruneUnwantedReasks })
  )
  void started
    .catch(() => {})
    .then(() =>
      afterPaint(() => {
        void service
          .connectRunningHostsAtLaunch()
          .catch((error: unknown) => {
            console.warn('[wsl-hosts] Could not connect WSL hosts at launch:', error)
          })
          .finally(() => hasLiveFullWindowOrFallback(null) && checkEveryWslMoveDistro())
      })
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
