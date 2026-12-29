// Which hosts this window still keeps: its saved paired servers and the agents shared with it. Every
// prune by host asks here, so a shared agent's host is never taken for a removed server.
import { listedSharedBotHostEnvironmentIds } from './shared-bot-hosts/shared-bot-host-catalog'

/** `pairedEnvironmentIds` plus the shared agents' hosts; null while either list is unknown, so
 *  nothing is pruned on a guess. Mirrors main's `readKnownRuntimeHostIds`. */
export function knownRuntimeHostIds(
  pairedEnvironmentIds: Iterable<string> | null
): ReadonlySet<string> | null {
  const shared = listedSharedBotHostEnvironmentIds()
  return pairedEnvironmentIds && shared ? new Set([...pairedEnvironmentIds, ...shared]) : null
}
