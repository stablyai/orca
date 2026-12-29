import type { StateCreator } from 'zustand'
import type { AppState, AppStoreSet } from '../../types'
import { isListedRemoteServer } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { UpdateCheckOptions } from '../../../../../shared/updater/update-status-types'
import type { RemoteServerUpdateEntry } from '../../../../../shared/remote-runtime/host-updates/remote-server-update-entry'
import { checkingRemoteServerUpdateEntry } from '../../../../../shared/remote-runtime/host-updates/remote-server-update-checking-entry'
import { createLazyActionGroup } from '../worktrees/lazy-core-slice-actions'

export type RemoteServerUpdateCheck = {
  revision: number
  options?: UpdateCheckOptions
}

export type RemoteServerUpdatesSlice = {
  remoteServerUpdates: Map<string, RemoteServerUpdateEntry>
  remoteServerUpdateCheckOptions: UpdateCheckOptions | null
  remoteServerUpdatesCheckRevision: number
  remoteServerUpdatesChecking: boolean
  remoteServerUpdatesRunning: boolean
  remoteServerUpdateDialogOpen: boolean
  /** Bumped synchronously on every open/close, so results from an earlier opening can be told apart. */
  remoteServerUpdateDialogOpeningId: number
  remoteServerUpdatesLastCheckedAt: number | null
  /** A re-check asked for while a check or update ran; it runs once both settle. */
  remoteServerUpdatesRecheckOwed: boolean
  /** Re-checks now, or once the running check or update settles, whether or not Settings is open. */
  requestRemoteServerUpdatesRecheck: () => void
  setRemoteServerUpdateDialogOpen: (open: boolean) => void
  /** For servers the catalog just dropped or re-paired: their entries described the old pairing. */
  forgetRemoteServerUpdates: (environmentIds: readonly string[]) => void
  refreshRemoteServerUpdates: (
    options?: UpdateCheckOptions
  ) => Promise<RemoteServerUpdateCheck | undefined>
  /** `updateAnyway` sends a held row's confirmation; Update all (no ids) skips held rows. */
  startRemoteServerUpdates: (
    environmentIds?: readonly string[],
    expectedCheck?: RemoteServerUpdateCheck,
    options?: { updateAnyway?: true }
  ) => Promise<void>
}

type SliceCreator = StateCreator<AppState, [], [], RemoteServerUpdatesSlice>

/** Kept per store, so separate stores (and tests) never share a running check or batch. */
export type RemoteServerUpdatesInFlight = {
  /** The running check's track (no `options` on the default one); the stored options lag behind it. */
  runningCheck?: { options?: UpdateCheckOptions }
  /** Servers in the running batches, with the pairing revision its calls are pinned to. */
  batchPairings: Map<string, number>
  /** The run each queued or updating server belongs to; a server leaves once its own update settles. */
  runOwners: Map<string, object>
}

export function runOwedRecheck(get: () => AppState, set: AppStoreSet): void {
  const state = get()
  if (
    state.remoteServerUpdatesRecheckOwed &&
    !state.remoteServerUpdatesChecking &&
    !state.remoteServerUpdatesRunning
  ) {
    set({ remoteServerUpdatesRecheckOwed: false })
    void state.refreshRemoteServerUpdates().catch(() => {})
  }
}

export const createRemoteServerUpdatesSlice: SliceCreator = (set, get) =>
  createSlice(set, get, { batchPairings: new Map(), runOwners: new Map() })

const createSlice = (
  set: AppStoreSet,
  get: () => AppState,
  inFlight: RemoteServerUpdatesInFlight
): RemoteServerUpdatesSlice => {
  // Check and update runs load on first use; warm calls stay synchronous, so the checking and
  // running flags still guard re-entry before the first await.
  const runs = createLazyActionGroup(() =>
    import('./remote-server-update-runs').then(({ createRemoteServerUpdateRuns }) =>
      createRemoteServerUpdateRuns(set, get, inFlight)
    )
  )
  return {
    remoteServerUpdates: new Map(),
    remoteServerUpdateCheckOptions: null,
    remoteServerUpdatesCheckRevision: 0,
    remoteServerUpdatesChecking: false,
    remoteServerUpdatesRunning: false,
    remoteServerUpdateDialogOpen: false,
    remoteServerUpdateDialogOpeningId: 0,
    remoteServerUpdatesLastCheckedAt: null,
    remoteServerUpdatesRecheckOwed: false,

    requestRemoteServerUpdatesRecheck: () => {
      set({ remoteServerUpdatesRecheckOwed: true })
      runOwedRecheck(get, set)
    },

    setRemoteServerUpdateDialogOpen: (open) =>
      set((state) => ({
        remoteServerUpdateDialogOpen: open,
        remoteServerUpdateDialogOpeningId:
          state.remoteServerUpdateDialogOpeningId +
          (open === state.remoteServerUpdateDialogOpen ? 0 : 1),
        ...(open ? {} : { remoteServerUpdateCheckOptions: null })
      })),

    refreshRemoteServerUpdates: runs((actions) => actions.refreshRemoteServerUpdates),
    startRemoteServerUpdates: runs((actions) => actions.startRemoteServerUpdates),

    forgetRemoteServerUpdates: (environmentIds) => {
      const entries = new Map(get().remoteServerUpdates)
      const restarted: [AppState['runtimeEnvironments'][number], RemoteServerUpdateEntry][] = []
      for (const id of environmentIds.filter((item) => entries.has(item))) {
        const environment = get().runtimeEnvironments.find((item) => item.id === id)
        const pinned = inFlight.batchPairings.get(id)
        if (
          environment &&
          pinned !== undefined &&
          (environment.pairingRevision ?? environment.createdAt) <= pinned
        ) {
          // No newer than the pairing a running update is pinned to: an out-of-order list, not a
          // re-pair. The update keeps its row so its result still lands.
          continue
        }
        if (environment && isListedRemoteServer(environment)) {
          // Still listed, so re-paired: the new pairing starts from its own check.
          const own = checkingRemoteServerUpdateEntry(environment)
          entries.set(id, own)
          restarted.push([environment, own])
        } else {
          entries.delete(id)
        }
      }
      if (entries.size === get().remoteServerUpdates.size && restarted.length === 0) {
        return
      }
      set({ remoteServerUpdates: entries })
      // The track the other rows are on, or are being checked on, so Update installs what this row
      // shows.
      const checkOptions =
        (inFlight.runningCheck
          ? inFlight.runningCheck.options
          : get().remoteServerUpdateCheckOptions) ?? undefined
      // A tick later, a check that published this re-pair itself, or a newer re-pair, has taken the
      // row over. Whoever no longer owns it sends nothing, so one check per server is in flight.
      void runs((actions) => actions.recheckRepairedServers)(restarted, checkOptions).catch(
        () => {}
      )
    }
  }
}
