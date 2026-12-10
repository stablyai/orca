// A WSL host never watches a Windows-drive (drvfs) root: inotify there misses edits made from
// Windows. The host skips the native watch for exactly these roots, so the file tree and open
// editor tabs treat them as unwatched and catch up when the user returns to the window.
import type { AppState } from '@/store/types'
import { isWslHostRuntimeEnvironment } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import {
  selectConnectingWslDistro,
  selectStoppedWslDistro
} from '@/runtime/hosts/wsl/wsl-host-stopped-status'

/** `/mnt/<letter>` or below: the default automount spelling of a Windows drive in a distro. */
export function isWindowsDriveMountPath(path: string): boolean {
  return /^\/mnt\/[A-Za-z](?:\/|$)/.test(path)
}

/** A path on a WSL host's Windows drive, which that host serves without a watcher. */
export function isUnwatchedWslHostDrivePath(
  state: Pick<AppState, 'runtimeEnvironments'>,
  environmentId: string | null | undefined,
  path: string | null | undefined
): boolean {
  return (
    !!environmentId &&
    !!path &&
    isWindowsDriveMountPath(path) &&
    state.runtimeEnvironments.some(
      (environment) => environment.id === environmentId && isWslHostRuntimeEnvironment(environment)
    )
  )
}

/** Its distro is stopped or still starting: a focus catch-up would fail or wake it, so it waits. */
export function isWslHostDistroDown(
  state: Pick<AppState, 'wslHostStatuses'>,
  environmentId: string | null | undefined
): boolean {
  return (
    selectStoppedWslDistro(state, environmentId) !== null ||
    selectConnectingWslDistro(state, environmentId) !== null
  )
}
