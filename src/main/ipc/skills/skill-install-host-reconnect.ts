import { reconnectIdleStoppedWslHost } from '../../runtime/environments/managed-orcad/runtime-environment-managed-tunnel'

/** An Install click restarts a WSL host's server Orca stopped idle. A stopped distro stays stopped: Start boots it. */
export async function reconnectForSkillInstall(environmentId: string | undefined): Promise<void> {
  if (environmentId) {
    await reconnectIdleStoppedWslHost(environmentId)
  }
}
