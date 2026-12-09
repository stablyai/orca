/** Async distro home probes (`echo $HOME` in the distro), cached as Windows UNC paths once they answer. */
import { buildWslExecArgs } from '../../../shared/shell/wsl/wsl-login-shell-command'
import { toWindowsWslPath } from '../../../shared/file-access/wsl-paths'
import { runWslExe } from '../execution/wsl-exe-process'
import { getCachedWslHome, rememberWslHome } from './wsl-home-cache'
import { signalWslDistroLaunched } from './wsl-distro-launch-signal'

// Measured on a slow PC: a cold systemd distro takes 4-11 s to answer its first exec, and killing
// wsl.exe mid-boot leaves the distro failing every call with Wsl/Service/E_UNEXPECTED for 14+ s.
// An async probe blocks nothing, so it waits out the boot.
const WSL_HOME_PROBE_ASYNC_TIMEOUT_MS = 60_000

export function wslHomeProbeArgs(distro: string): string[] {
  return buildWslExecArgs(distro, ['bash', '-c', 'echo $HOME'])
}

/** In-flight probes; the sync probe stays out while one waits out a boot. */
export const wslHomeProbeCache = new Map<string, Promise<string | null>>()

/** Share asynchronous distro-home probes; only successful homes enter the lifetime cache. */
export async function getWslHomeAsync(distro: string): Promise<string | null> {
  const cachedHome = getCachedWslHome(distro)
  if (cachedHome !== undefined) {
    return cachedHome
  }
  const inflight = wslHomeProbeCache.get(distro)
  if (inflight) {
    return inflight
  }

  const probe = runWslExe(wslHomeProbeArgs(distro), undefined, WSL_HOME_PROBE_ASYNC_TIMEOUT_MS)
    .then((output) => {
      const home = output.trim()
      if (!home || !home.startsWith('/')) {
        return null
      }
      const uncPath = toWindowsWslPath(home, distro)
      signalWslDistroLaunched(distro)
      return rememberWslHome(distro, uncPath)
    })
    .catch(() => null)
    .finally(() => {
      if (wslHomeProbeCache.get(distro) === probe) {
        wslHomeProbeCache.delete(distro)
      }
    })
  wslHomeProbeCache.set(distro, probe)
  return probe
}
