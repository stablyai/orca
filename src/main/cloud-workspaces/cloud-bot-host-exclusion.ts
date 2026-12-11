// Keeps Orca Cloud workspaces (and other per-workspace recipe VMs) out of what bots read from
// paired servers: each sandbox serves one workspace and sleeps when idle, so it never hosts bots.
import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { isExcludedFromBotHosts } from '../../shared/remote-runtime/host-catalog/orca-cloud-environment-name'
import { listEnvironments } from '../../shared/remote-runtime/host-store/runtime-environment-store'
import type { RuntimeEnvironmentSource } from '../../shared/remote-runtime/host-catalog/runtime-environments'
import { withCloudPairingMark } from './cloud-paired-environment-ids'

type SavedServer = { id: string; name: string; source?: RuntimeEnvironmentSource }

const readSavedServers = async (): Promise<readonly SavedServer[]> =>
  listEnvironments(getAppEnvironment().getPath('userData'))

/** `servers` without the ones that can't host bots. A failed read keeps them all, as before. */
export async function withoutCloudBotHosts<T extends { environmentId: string }>(
  servers: readonly T[],
  read: () => Promise<readonly SavedServer[]> = readSavedServers
): Promise<T[]> {
  if (servers.length === 0) {
    return []
  }
  const saved = await read().catch(() => [])
  const excluded = new Set(
    saved.filter((env) => isExcludedFromBotHosts(withCloudPairingMark(env))).map((env) => env.id)
  )
  return servers.filter((server) => !excluded.has(server.environmentId))
}
