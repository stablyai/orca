import type { StateCreator } from 'zustand'
import type { AppState } from '../../types'
import { isRuntimeHostPairingRefused } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { isListedRemoteServer } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { UpdateCheckOptions } from '../../../../../shared/updater/update-status-types'
import {
  checkingRemoteServerUpdateEntry,
  inspectRemoteServerUpdate,
  type RemoteServerUpdateEntry
} from '../../../../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import { runRemoteServerUpdateBatch } from '@/runtime/hosts/updates/remote-server-update-batch'
import { createTransport, ownsEntry, replaceOwnEntry } from './remote-server-update-store-transport'
import { readFleetTarget, settleFleetInspection } from './fleet-inspection'
import { refreshingRemoteServerRows } from './fleet-update-target'
import { drainFleetQueue, fleetRunPhase, isValidStagedRow, remoteRunner } from './fleet-run-engine'

const MAX_CONCURRENT_REMOTE_SERVER_UPDATES = 2
const MAX_CONCURRENT_REMOTE_SERVER_INSPECTIONS = 4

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
  /** `onlyEnvironmentIds` re-reads just those servers and leaves every other row as it is. */
  refreshRemoteServerUpdates: (
    options?: UpdateCheckOptions,
    onlyEnvironmentIds?: readonly string[]
  ) => Promise<RemoteServerUpdateCheck | undefined>
  startRemoteServerUpdates: (
    environmentIds?: readonly string[],
    expectedCheck?: RemoteServerUpdateCheck
  ) => Promise<void>
}

type SliceCreator = StateCreator<AppState, [], [], RemoteServerUpdatesSlice>

/** Kept per store, so separate stores (and tests) never share a running check or batch. */
type InFlight = {
  /** The running check's track (no `options` on the default one); the stored options lag behind it. */
  runningCheck?: { options?: UpdateCheckOptions }
  /** Servers in the running batch, with the pairing revision its calls are pinned to. */
  batchPairings: Map<string, number>
}

function runOwedRecheck(get: () => AppState, set: Parameters<SliceCreator>[0]): void {
  const state = get()
  if (state.remoteServerUpdatesChecking || state.remoteServerUpdatesRunning) {
    return
  }
  const fleet = state.pendingFleetInspection
  if (state.remoteServerUpdatesRecheckOwed) {
    set({ remoteServerUpdatesRecheckOwed: false })
    void state.refreshRemoteServerUpdates().catch(() => {})
  } else if (fleet) {
    // Re-queued so the trigger reads only what the finished check left uncovered.
    set({ pendingFleetInspection: null })
    void state.requestFleetInspection(fleet.hostSetKey)
  }
  drainFleetQueue(get, set)
}

export const createRemoteServerUpdatesSlice: SliceCreator = (set, get) =>
  createSlice(set, get, { batchPairings: new Map() })

const createSlice = (
  set: Parameters<SliceCreator>[0],
  get: () => AppState,
  inFlight: InFlight
): RemoteServerUpdatesSlice => ({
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

  refreshRemoteServerUpdates: async (options, onlyEnvironmentIds) => {
    if (get().remoteServerUpdatesChecking || get().remoteServerUpdatesRunning) {
      return
    }
    const fleet = get().activeFleetInspection
    let target: string | null = null
    let completed = false
    const checkOptions = options
      ? {
          includePrerelease: Boolean(options.includePrerelease),
          includePerfPrerelease: Boolean(options.includePerfPrerelease),
          ...(options.ignoreUpdateDelay !== undefined
            ? { ignoreUpdateDelay: Boolean(options.ignoreUpdateDelay) }
            : {})
        }
      : undefined
    inFlight.runningCheck = { options: checkOptions }
    // Even a failed re-check invalidates the last successful check's targets.
    const previousCheckOptions = get().remoteServerUpdateCheckOptions
    const revision = get().remoteServerUpdatesCheckRevision + 1
    set({
      remoteServerUpdatesChecking: true,
      remoteServerUpdatesCheckRevision: revision,
      ...(checkOptions ? { remoteServerUpdateCheckOptions: checkOptions } : {})
    })
    try {
      // Read first, so a target that flips while the catalog loads can't leave stale rows.
      const clientVersion = fleet?.target ?? (await readFleetTarget(get, set))
      target = clientVersion
      const listed = await window.api.runtimeEnvironments.list()
      const environments = listed.filter(isListedRemoteServer)
      get().setRuntimeEnvironments(listed)
      const previous = get().remoteServerUpdates
      const only = onlyEnvironmentIds && new Set(onlyEnvironmentIds)
      // A valid staged row keeps its identity, so the run that staged it still owns it.
      const keep = (row: RemoteServerUpdateEntry) => isValidStagedRow(get(), row, clientVersion)
      const initial = refreshingRemoteServerRows(environments, previous, only, keep)
      const inspected = environments.filter(({ id }) => initial.get(id) !== previous.get(id))
      set({ remoteServerUpdates: initial })
      await runRemoteServerUpdateBatch(
        inspected,
        MAX_CONCURRENT_REMOTE_SERVER_INSPECTIONS,
        async (environment) => {
          const own = initial.get(environment.id)!
          // One server's failed read leaves its row as it was; it never stops the other reads.
          const entry = await inspectRemoteServerUpdate(
            environment,
            clientVersion,
            createTransport(undefined, ownsEntry(get, own)),
            checkOptions
          ).catch(() => null)
          if (!entry) {
            return
          }
          const previousEntry = previous.get(environment.id)
          // Only an explicit check or a changed offer/runtime retires a failed update and its error.
          const keepFailure =
            !checkOptions &&
            entry.phase === 'available' &&
            previousEntry?.phase === 'failed' &&
            previousEntry.targetVersion === entry.targetVersion &&
            previousEntry.runtimeId === entry.runtimeId
          replaceOwnEntry(
            get,
            set,
            own,
            keepFailure ? { ...entry, phase: 'failed', error: previousEntry.error } : entry
          )
        }
      )
      set({
        remoteServerUpdatesLastCheckedAt: Date.now(),
        // After a default check, the dialog must dispatch for the targets it now displays.
        ...(checkOptions ? {} : { remoteServerUpdateCheckOptions: null })
      })
      completed = true
      return { revision, options: checkOptions }
    } catch (error) {
      // A failed check kept the old targets. Restore their track unless the dialog cleared it.
      if (checkOptions && get().remoteServerUpdateCheckOptions === checkOptions) {
        set({ remoteServerUpdateCheckOptions: previousCheckOptions })
      }
      throw error
    } finally {
      inFlight.runningCheck = undefined
      set({
        remoteServerUpdatesChecking: false,
        ...settleFleetInspection(get(), fleet, target, completed)
      })
      runOwedRecheck(get, set)
    }
  },

  startRemoteServerUpdates: async (environmentIds, expectedCheck) => {
    // A check in flight is about to replace the targets; starting now would act on a stale cohort.
    const state = get()
    if (
      state.remoteServerUpdatesRunPhase !== 'idle' ||
      state.remoteServerUpdatesChecking ||
      (expectedCheck && expectedCheck.revision !== state.remoteServerUpdatesCheckRevision)
    ) {
      return
    }
    const selected = new Set(environmentIds ?? [])
    const checkOptions = expectedCheck
      ? expectedCheck.options
      : state.remoteServerUpdateCheckOptions
    const entries = [...state.remoteServerUpdates.values()].filter(
      (entry) =>
        ['available', 'failed', 'downloaded'].includes(entry.phase) &&
        (selected.size === 0 || selected.has(entry.environmentId)) &&
        !isRuntimeHostPairingRefused(state.runtimeStatusByEnvironmentId.get(entry.environmentId))
    )
    if (entries.length === 0) {
      return
    }
    const pairings = new Map(
      state.runtimeEnvironments.map((item) => [item.id, item.pairingRevision ?? item.createdAt])
    )
    const queued = new Map(
      entries.map((entry): [string, RemoteServerUpdateEntry] => [
        entry.environmentId,
        { ...entry, phase: 'queued', error: null }
      ])
    )
    set((state) => ({
      remoteServerUpdates: new Map([...state.remoteServerUpdates, ...queued]),
      ...fleetRunPhase('running')
    }))
    // Every row the batch owns, queued or finished, not just the ones running right now.
    for (const entry of entries) {
      const pinned = pairings.get(entry.environmentId)
      if (pinned !== undefined) {
        inFlight.batchPairings.set(entry.environmentId, pinned)
      }
    }
    try {
      await runRemoteServerUpdateBatch(
        entries,
        MAX_CONCURRENT_REMOTE_SERVER_UPDATES,
        async (entry) => {
          let shown = queued.get(entry.environmentId)!
          await remoteRunner(state, entry)(
            entry,
            createTransport(pairings, undefined, entry.runtimeId?.trim() || undefined),
            (progress) => {
              replaceOwnEntry(get, set, shown, progress)
              shown = progress
            },
            checkOptions ? { checkOptions } : undefined
          )
        }
      )
    } finally {
      inFlight.batchPairings.clear()
      set({ ...fleetRunPhase('idle'), remoteServerUpdatesLastCheckedAt: Date.now() })
      runOwedRecheck(get, set)
    }
  },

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
    void Promise.resolve()
      .then(async () => {
        const owned = restarted.filter(([, own]) => ownsEntry(get, own)())
        // Async, so a synchronous throw also rejects into each row's catch.
        const clientVersion = owned.length > 0 ? readFleetTarget(get, set) : undefined
        await runRemoteServerUpdateBatch(
          owned,
          MAX_CONCURRENT_REMOTE_SERVER_INSPECTIONS,
          async ([environment, own]) => {
            let next: RemoteServerUpdateEntry
            try {
              next = await inspectRemoteServerUpdate(
                environment,
                (await clientVersion) ?? '',
                createTransport(undefined, ownsEntry(get, own)),
                checkOptions
              )
            } catch (error) {
              // A failed read would otherwise leave the row on "checking" until the next full check.
              next = {
                ...own,
                phase: 'offline',
                error: error instanceof Error ? error.message : String(error)
              }
            }
            replaceOwnEntry(get, set, own, next)
          }
        )
      })
      .catch(() => {})
  }
})
