/** #49559: the launch connect never installs a server the distro lacks; only the user's Connect does. */
import type {
  WslDistroHolder,
  WslDistroHolderEnsureResult
} from '../discovery/wsl-distro-holder-types'
import { WslOrcadNotInstalledError } from './connection/wsl-orcad-connection-errors'

/**
 * Refuses before anything is materialized or installed. A holder this connect spawned is released
 * first: host holders are kept for the session (and adopted next launch), so it would hold a
 * server-less distro up and defeat WSL's idle stop. One it adopted predates this connect: kept.
 */
export async function refuseUninstalled(
  distro: string,
  { requireInstalled }: { requireInstalled?: boolean },
  holder: Pick<WslDistroHolder, 'release'>,
  { holder: held }: { holder: WslDistroHolderEnsureResult['outcome'] },
  { activationRecord }: { activationRecord: { active: string | null } }
): Promise<void> {
  if (!requireInstalled || activationRecord.active) {
    return
  }
  if (held === 'spawned') {
    await holder.release(distro).catch(() => {})
  }
  throw new WslOrcadNotInstalledError(distro)
}
