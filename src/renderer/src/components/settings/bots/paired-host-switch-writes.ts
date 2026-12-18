// A paired host's server switches, written one at a time per host and server. While writes are on
// their way the last choice shows over any read; the shared read is changed only by a write the host
// saved, so a failed one (the host offline, say) falls back to what the host last kept.
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { PairedServerListItem } from '../../../../../shared/rpc-contract/paired-server-asks-params'

type Access = PairedServerListItem['access']

type Write = { queue: Promise<void>; access: Access }

const writes = new Map<string, Write>()
const listeners = new Set<() => void>()
/** Each switch's pending choice, replaced whole on every change so readers compare by identity. */
let pendingSnapshot: ReadonlyMap<string, Access> = new Map()

const writeKey = (hostId: ExecutionHostId, environmentId: string): string =>
  `${hostId}\n${environmentId}`

function publish(): void {
  pendingSnapshot = new Map([...writes].map(([key, write]) => [key, write.access]))
  for (const listener of listeners) {
    listener()
  }
}

export function subscribeHostSwitchWrites(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Every switch's pending choice; a new map whenever a write starts or the last one settles. */
export function readPendingHostSwitches(): ReadonlyMap<string, Access> {
  return pendingSnapshot
}

/** The choice a write still on its way makes; undefined when none is. */
export function pendingHostSwitchAccess(
  hostId: ExecutionHostId,
  environmentId: string,
  pending: ReadonlyMap<string, Access> = pendingSnapshot
): Access | undefined {
  return pending.get(writeKey(hostId, environmentId))
}

export type HostSwitchWriteDeps = {
  write: () => Promise<void>
  /** The host saved it: the shared read may show it now. */
  saved: (access: Access) => void
  failed: (error: unknown) => void
  /** The last write for this switch settled, saved or not: read what the host kept. */
  settled: () => void
}

/** Queues one switch write behind any earlier one for the same host and server. */
export function writeHostSwitch(
  hostId: ExecutionHostId,
  environmentId: string,
  allowed: boolean,
  deps: HostSwitchWriteDeps
): Promise<void> {
  const key = writeKey(hostId, environmentId)
  const access: Access = allowed ? 'allowed' : 'dismissed'
  const entry: Write = {
    access,
    queue: (writes.get(key)?.queue ?? Promise.resolve())
      .then(deps.write)
      .then(() => deps.saved(access))
      .catch(deps.failed)
      .finally(() => {
        if (writes.get(key) === entry) {
          writes.delete(key)
          publish()
          deps.settled()
        }
      })
  }
  writes.set(key, entry)
  publish()
  return entry.queue
}
