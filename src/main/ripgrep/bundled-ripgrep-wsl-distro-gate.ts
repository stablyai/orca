import {
  blockedWslDistroForPath,
  WslBridgeOfflineError,
  WslDistroStoppedError,
  WslDistroUnverifiableError
} from '../wsl/filesystem/wsl-unc-access-gate'
import { assertBundledRipgrepRootOnHost } from './bundled-ripgrep-spawn'

/**
 * Refuses an rg listing or search of `rootPath` that would touch a WSL distro (E9). rg runs on the
 * host only: a `\\wsl.localhost` root is an offline bridge project, refused before any probe. A
 * drive letter mapped into a distro still reads over 9P, so it waits for that distro to be
 * confirmed running; opening a menu, palette or search box is not a start. Checked on the
 * requested path, before realpath or spawn. A user act for the distro passes. The leased running
 * read costs no subprocess per call.
 */
export async function assertBundledRipgrepRootDistroRunning(rootPath: string): Promise<void> {
  assertBundledRipgrepRootOnHost(rootPath)
  const blocked = await blockedWslDistroForPath(rootPath)
  if (blocked?.state === 'offline') {
    // Quick open and search in an offline bridge project: Move or Remove, never "retry".
    throw new WslBridgeOfflineError(blocked.distro, blocked.drive, blocked.driveProject)
  }
  if (blocked?.state === 'stopped') {
    // Retrying the listing is background too, so the hint names the act that starts it.
    throw new WslDistroStoppedError(blocked.distro, { retryStartsIt: false })
  }
  if (blocked) {
    throw new WslDistroUnverifiableError(blocked.distro)
  }
}
