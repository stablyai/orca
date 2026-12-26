/** A distro unregistered and imported again under its name gets no server without the user's Connect. */
import { OrcadHostUnsupportedError } from '../../orcad/diagnostics/orcad-host-unavailable'
import type { WslAccountFacts } from './wsl-orcad-account-facts'

/** Final until the user's Connect, which may pair with the distro that is there now. */
export class WslDistroReplacedError extends OrcadHostUnsupportedError {
  constructor(distro: string) {
    super(
      `${distro} was replaced, restored or imported again since Orca last used it. If it is the ` +
        'distro you want, choose Connect for it in Settings → Remote Orca servers. If not, remove ' +
        'the host there. Nothing in the distro is deleted.'
    )
    this.name = 'WslDistroReplacedError'
  }
}

/**
 * A restored backup still holds the paired server's key and connects as before. The host keeps its
 * recorded id even then: moving projects into another distro waits for the user's click.
 */
export async function refuseReplacedDistro(
  distro: string,
  { account, ownKey }: WslAccountFacts,
  pairedKey: string | undefined,
  { recordedId, registeredId }: { recordedId: string; registeredId: Promise<string | null> }
): Promise<void> {
  const id = await registeredId
  if (!id || id === recordedId) {
    return
  }
  if (!account) {
    throw new Error(
      `Orca couldn't check whether ${distro} is still the distro it last used. Nothing was changed.`
    )
  }
  if (!pairedKey || ownKey !== pairedKey) {
    throw new WslDistroReplacedError(distro)
  }
}
