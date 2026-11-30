import type { AppState } from '../../types'
import type { PublicKnownRuntimeEnvironment } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import {
  checkingRemoteServerUpdateEntry,
  type RemoteServerUpdateEntry
} from '../../../../../shared/remote-runtime/host-updates/remote-server-update-coordinator'

/** A check's or update's right to publish: its claim in the write order and its pairing. */
export type WriteFence = { claim: number; pairing: number | null }
export type CheckItem = { environment: PublicKnownRuntimeEnvironment; fence: WriteFence }
export type FencedEntry = {
  environmentId: string
  fence: WriteFence
  entry: RemoteServerUpdateEntry
}

type MayPublish = (state: AppState, environmentId: string, fence: WriteFence) => boolean

/** The map without still-"checking" placeholders a failed foreground pass owns; null if none. */
export function withoutOwnedPlaceholders(
  state: AppState,
  items: readonly CheckItem[],
  mayPublish: MayPublish
): Map<string, RemoteServerUpdateEntry> | null {
  let next: Map<string, RemoteServerUpdateEntry> | null = null
  for (const { environment, fence } of items) {
    const existing = state.remoteServerUpdates.get(environment.id)
    if (existing?.phase === 'checking' && mayPublish(state, environment.id, fence)) {
      next ??= new Map(state.remoteServerUpdates)
      next.delete(environment.id)
    }
  }
  return next
}

/** Offline results for still-"checking" entries that could not be compared. */
export function offlineResultsForUnchecked(
  state: AppState,
  items: readonly CheckItem[],
  error: string
): FencedEntry[] {
  return items
    .filter(
      ({ environment }) => state.remoteServerUpdates.get(environment.id)?.phase === 'checking'
    )
    .map(({ environment, fence }) => ({
      environmentId: environment.id,
      fence,
      entry: { ...checkingRemoteServerUpdateEntry(environment), phase: 'offline', error }
    }))
}
