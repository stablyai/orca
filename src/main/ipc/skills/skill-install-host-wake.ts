import { wakeIdleStoppedWslHost } from '../../runtime/environments/managed-orcad/runtime-environment-managed-tunnel'

/** Only for an Install click: it wakes a WSL host Orca stopped idle, booting the distro if needed. */
export async function wakeHostForSkillInstall(environmentId: string | undefined): Promise<void> {
  if (environmentId) {
    await wakeIdleStoppedWslHost(environmentId)
  }
}
