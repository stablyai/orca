import { loadWindowsTerminalCapabilities } from '../capabilities/windows-terminal-capabilities'
import { findMissingWslDistroTerminalRefusal } from '../../../../../shared/execution-host/project-runtime-terminal-refusal'

/**
 * wsl.exe refused `distro` as not registered. Main asks the registry and forgets the distro only
 * when it confirms; then the shared capability answer re-reads the list, so the next terminal is
 * refused up front. Runs only after the refusal, so a healthy spawn never pays for it.
 */
export async function confirmUnregisteredWslDistro(distro: string): Promise<boolean> {
  const gone = await window.api.wsl.confirmUnregisteredDistro(distro).catch(() => false)
  if (gone) {
    await loadWindowsTerminalCapabilities({ force: true })
  }
  return gone
}

// A refusal re-reads the distro list at most once a minute per distro, so repeated "+" can't loop.
const MISSING_RELOAD_INTERVAL_MS = 60_000
const lastMissingReloadAt = new Map<string, number>()

/**
 * A pane was refused because the cached list lacks its distro. Panes resolve from that cache, which
 * reloads only when a capability hook mounts, so re-read it here: once the user re-imports the
 * distro, the next new terminal is allowed without opening Settings or switching workspaces.
 */
export function reloadWslDistrosAfterMissingRefusal(
  message: string,
  now = Date.now()
): Promise<void> | null {
  const refusal = message
    .split('\n')
    .map(findMissingWslDistroTerminalRefusal)
    .find((found) => found !== null)
  if (!refusal) {
    return null
  }
  const key = (refusal.distro ?? '').trim().toLowerCase()
  const last = lastMissingReloadAt.get(key)
  if (last !== undefined && now - last < MISSING_RELOAD_INTERVAL_MS) {
    return null
  }
  lastMissingReloadAt.set(key, now)
  return loadWindowsTerminalCapabilities({ force: true }).then(() => undefined)
}
