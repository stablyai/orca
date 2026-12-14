import { wslDistroNotInstalledMessage } from '../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-installed-refusal'
import {
  WslDistroStoppedError,
  WslDistroUnverifiableError
} from '../filesystem/wsl-unc-access-gate'
import {
  confirmUnregisteredWslDistro,
  type ReadWslDistroRegistrations
} from './wsl-distro-registration-check'

export class WslDistroNotInstalledError extends Error {
  readonly code = 'WSL_DISTRO_NOT_INSTALLED'

  constructor(readonly distro: string) {
    super(wslDistroNotInstalledMessage(distro))
    this.name = 'WslDistroNotInstalledError'
  }
}

/**
 * A background read refused because its distro isn't running: when the registry confirms the
 * distro unregistered, the not-installed refusal instead. Every other failure (a deleted folder,
 * an authorization refusal, a remote host's error) passes through untouched.
 */
export async function explainUnregisteredWslDistroRead(
  error: unknown,
  options: { connectionId?: string | null; read?: ReadWslDistroRegistrations } = {}
): Promise<unknown> {
  if (
    options.connectionId ||
    !(error instanceof WslDistroStoppedError || error instanceof WslDistroUnverifiableError)
  ) {
    return error
  }
  return (await confirmUnregisteredWslDistro(error.distro, options.read))
    ? new WslDistroNotInstalledError(error.distro)
    : error
}
