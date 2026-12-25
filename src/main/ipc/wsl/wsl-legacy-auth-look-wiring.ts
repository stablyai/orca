import { isWslDistroFreeOfLegacyAuth } from '../../codex-accounts/legacy-wsl-auth-drain/legacy-wsl-auth-look'
import { saveLegacyWslAuthLook } from '../../codex-accounts/legacy-wsl-auth-drain/legacy-wsl-auth-free-distros'
import { isWslDistroRunning } from '../../wsl/discovery/wsl-background-distro-gate'
import { readWslDistroRegistryId } from '../../wsl/discovery/wsl-distro-registry-id'

/** Leaves the connection's own start-up alone. */
const LOOK_DELAY_MS = 30_000

const lookedAtDistroIds = new Set<string>()

/** Once per distro and launch, and only while its host is still connected: never starts a distro. */
export function lookForLegacyWslAuthLater(
  distro: string,
  isHostConnected: () => Promise<boolean>
): void {
  const timer = setTimeout(() => {
    void look(distro, isHostConnected).catch((error: unknown) =>
      console.warn('[codex-wsl-auth-drain] Could not look for a retired sign-in:', error)
    )
  }, LOOK_DELAY_MS)
  timer.unref?.()
}

async function look(distro: string, isHostConnected: () => Promise<boolean>): Promise<void> {
  const distroId = await readWslDistroRegistryId(distro)
  if (!distroId || !(await isHostConnected()) || !(await isWslDistroRunning(distro))) {
    return
  }
  if (lookedAtDistroIds.has(distroId)) {
    return
  }
  lookedAtDistroIds.add(distroId)
  await saveLegacyWslAuthLook(distroId, await isWslDistroFreeOfLegacyAuth(distro))
}
