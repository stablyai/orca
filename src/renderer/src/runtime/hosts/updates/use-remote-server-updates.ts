import { useMemo } from 'react'
import { isRuntimeHostPairingRefused } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { RemoteServerUpdateEntry } from '../../../../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { AppState } from '@/store/types'
import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-host-status-entry'

type Entries = Map<string, RemoteServerUpdateEntry>

// What a server can no longer back once it refuses this pairing: an offer, a retry, "up to date".
const WITHDRAWN: ReadonlySet<string> = new Set([
  'available',
  'failed',
  'waiting',
  'current',
  'updated'
])

/** One id per line: servers still showing such a state that now refuse this pairing. */
export function refusedRemoteServerUpdateIds(entries: Entries, statuses: RuntimeStatuses): string {
  let ids = ''
  for (const entry of entries.values()) {
    if (
      WITHDRAWN.has(entry.phase) &&
      isRuntimeHostPairingRefused(statuses.get(entry.environmentId))
    ) {
      ids += `${entry.environmentId}\n`
    }
  }
  return ids
}

/** Those servers as the next check would leave them: unreachable, with nothing to update or retry. */
export function withoutRefusedRemoteServerUpdates(entries: Entries, refusedIds: string): Entries {
  if (!refusedIds) {
    return entries
  }
  const next = new Map(entries)
  for (const id of refusedIds.split('\n')) {
    const entry = entries.get(id)
    if (entry) {
      next.set(id, { ...entry, phase: 'offline', targetVersion: null, error: null })
    }
  }
  return next
}

const selectRefusedIds = (state: AppState, statuses: RuntimeStatuses): string =>
  refusedRemoteServerUpdateIds(state.remoteServerUpdates, statuses)

/** The update entries every surface shows, so a revoked or replaced server offers no action on any. */
export function useRemoteServerUpdates(): Entries {
  const entries = useAppStoreKey('remoteServerUpdates')
  const refusedIds = useAppStoreWithHostStatuses(selectRefusedIds)
  return useMemo(
    () => withoutRefusedRemoteServerUpdates(entries, refusedIds),
    [entries, refusedIds]
  )
}
