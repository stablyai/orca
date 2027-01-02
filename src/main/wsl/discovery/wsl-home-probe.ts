/** Async distro home probes (`$HOME` via the distro's /bin/sh), cached as Windows UNC paths once they answer. */
import { buildWslExecArgs } from '#shared/shell/wsl/wsl-login-shell-command'
import { toWindowsWslPath } from '#shared/file-access/wsl-paths'
import { runWslExe } from '../execution/wsl-exe-process'
import { readWslInstallation } from './wsl-installation'
import { getCachedWslHome, rememberWslHome, wslHomeKey } from './wsl-home-cache'

// Measured on a slow PC: a cold systemd distro takes 4-11 s to answer its first exec, and killing
// wsl.exe mid-boot leaves the distro failing every call with Wsl/Service/E_UNEXPECTED for 14+ s.
// An async probe blocks nothing, so it waits out the boot.
const WSL_HOME_PROBE_ASYNC_TIMEOUT_MS = 60_000

export function wslHomeProbeArgs(distro: string): string[] {
  // Not bash: minimal distros (e.g. Alpine) ship only a POSIX sh.
  return buildWslExecArgs(distro, ['/bin/sh', '-c', 'printf %s "$HOME"'])
}

/** In-flight probes; the sync probe stays out while one waits out a boot. */
export const wslHomeProbeCache = new Map<string, Promise<string | null>>()

/** Share asynchronous distro-home probes; only successful homes enter the lifetime cache. */
export async function getWslHomeAsync(distroName: string): Promise<string | null> {
  const distro = distroName.trim()
  if (!distro) {
    return null
  }
  const cachedHome = getCachedWslHome(distro)
  if (cachedHome !== undefined) {
    return cachedHome
  }
  const key = wslHomeKey(distro)
  const inflight = wslHomeProbeCache.get(key)
  if (inflight) {
    return inflight
  }

  // Without WSL installed, wsl.exe opens the installer; once this answers, process-host refuses it.
  const installed = process.platform === 'win32' ? readWslInstallation() : Promise.resolve()
  const probe = installed
    .then(() => runWslExe(wslHomeProbeArgs(distro), undefined, WSL_HOME_PROBE_ASYNC_TIMEOUT_MS))
    .then((output) => {
      const home = output.trim()
      if (wslHomeProbeCache.get(key) !== probe || !home.startsWith('/')) {
        return null
      }
      const uncPath = toWindowsWslPath(home, distro)
      return rememberWslHome(distro, uncPath)
    })
    .catch(() => null)
    .finally(() => {
      if (wslHomeProbeCache.get(key) === probe) {
        wslHomeProbeCache.delete(key)
      }
    })
  wslHomeProbeCache.set(key, probe)
  return probe
}
