import type { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import type { DaemonSessionOwnerResolver } from './daemon-session-owner-resolution'

export async function reconcileDaemonRouterSessions(
  adapters: readonly DaemonPtyAdapter[],
  ownerResolver: DaemonSessionOwnerResolver<DaemonPtyAdapter>,
  validWorktreeIds: Set<string>
): Promise<{ alive: string[]; killed: string[] }> {
  const alive: string[] = []
  const killed: string[] = []
  // Only a unique live owner may receive a route. Null marks an ambiguous or dead session.
  const owners = new Map<string, DaemonPtyAdapter | null>()
  for (const adapter of adapters) {
    const result = await adapter.reconcileOnStartup(validWorktreeIds)
    // Avoid the argument limit when reconciling large restored-session inventories.
    for (const id of result.alive) {
      alive.push(id)
      const previous = owners.get(id)
      owners.set(id, previous === undefined || previous === adapter ? adapter : null)
    }
    for (const id of result.killed) {
      killed.push(id)
    }
  }
  for (const id of killed) {
    if (!owners.has(id)) {
      owners.set(id, null)
    }
  }
  for (const [id, owner] of owners) {
    if (owner) {
      ownerResolver.recordRoute(id, owner)
    } else {
      ownerResolver.forgetRoute(id)
    }
  }
  return { alive, killed }
}
