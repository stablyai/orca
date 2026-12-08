import { wslDistroNotInstalledMessage } from '../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-installed-refusal'
import { wslDistroForPath } from '../filesystem/wsl-unc-access-gate'
import { readWslDistroRegistrations, type WslDistroRegistration } from './wsl-distro-registry-id'
import { forgetUnregisteredWslDistro } from './distro-catalog'

export class WslDistroNotInstalledError extends Error {
  readonly code = 'WSL_DISTRO_NOT_INSTALLED'

  constructor(readonly distro: string) {
    super(wslDistroNotInstalledMessage(distro))
    this.name = 'WslDistroNotInstalledError'
  }
}

/** Unregistered only on a read that lists distros without it; an unreadable or empty read is unknown. */
export async function isWslDistroKnownUnregistered(
  distro: string,
  read: () => Promise<WslDistroRegistration[] | null> = readWslDistroRegistrations
): Promise<boolean> {
  const registrations = await read().catch(() => null)
  if (!registrations || registrations.length === 0) {
    return false
  }
  const key = distro.trim().toLowerCase()
  return !registrations.some((entry) => entry.distro.trim().toLowerCase() === key)
}

/**
 * A failed read of `path`: when its distro is no longer registered, the not-installed refusal
 * instead of "not running" or a raw fs error. Asks the registry (reg.exe, never wsl.exe, so it
 * can't boot anything) only after a failure, never on a read that worked.
 */
export async function explainUnregisteredWslDistroRead(
  path: string,
  error: unknown,
  read?: () => Promise<WslDistroRegistration[] | null>
): Promise<unknown> {
  const distro = wslDistroForPath(path)
  if (!distro || !(await isWslDistroKnownUnregistered(distro, read))) {
    return error
  }
  forgetUnregisteredWslDistro(distro)
  return new WslDistroNotInstalledError(distro)
}
