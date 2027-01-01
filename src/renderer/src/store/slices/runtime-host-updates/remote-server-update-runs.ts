import type { AppState, AppStoreSet } from '../../types'
import { listRuntimeEnvironmentsForDisplay } from '../runtime-status/runtime-status-hydration'
import { isRuntimeHostPairingRefused } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { isListedRemoteServer } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { UpdateCheckOptions } from '../../../../../shared/updater/update-status-types'
import {
  checkingRemoteServerUpdateEntry,
  inspectRemoteServerUpdate,
  isRemoteServerBatchUpdatable,
  runRemoteServerUpdate,
  type RemoteServerUpdateEntry
} from '../../../../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import { isRemoteServerUpdatable } from '#shared/remote-runtime/host-updates/remote-server-update-entry'
import { createRemoteServerUpdateObserver } from '@/diagnostics/telemetry/remote-outcome-telemetry'
import { errorMessage } from '../../../../../shared/errors/error-message'
import { runRemoteServerUpdateBatch } from '@/runtime/hosts/updates/remote-server-update-batch'
import {
  createTransport,
  followWaitingEntry,
  ownsEntry,
  replaceOwnEntry
} from './remote-server-update-store-transport'
import {
  runOwedRecheck,
  type RemoteServerUpdatesInFlight,
  type RemoteServerUpdatesSlice
} from './remote-server-updates'

const MAX_CONCURRENT_REMOTE_SERVER_UPDATES = 2

type RemoteServerUpdateRuns = Pick<
  RemoteServerUpdatesSlice,
  'refreshRemoteServerUpdates' | 'startRemoteServerUpdates'
> & {
  /** Re-checks servers a re-pair reset, unless a newer check has taken their rows over. */
  recheckRepairedServers: (
    restarted: readonly [AppState['runtimeEnvironments'][number], RemoteServerUpdateEntry][],
    checkOptions: UpdateCheckOptions | undefined
  ) => Promise<void>
}

/** Check and update runs; remote-server-updates.ts loads them on first use, off the boot graph. */
export function createRemoteServerUpdateRuns(
  set: AppStoreSet,
  get: () => AppState,
  inFlight: RemoteServerUpdatesInFlight
): RemoteServerUpdateRuns {
  return {
    refreshRemoteServerUpdates: async (options) => {
      if (get().remoteServerUpdatesChecking || get().remoteServerUpdatesRunning) {
        return
      }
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
        const listed = await listRuntimeEnvironmentsForDisplay(get)
        const environments = listed?.filter(isListedRemoteServer) ?? []
        if (listed) {
          get().setRuntimeEnvironments(listed)
        }
        const previous = get().remoteServerUpdates
        const initial = new Map(
          environments.map((environment) => {
            const existing = previous.get(environment.id)
            return [
              environment.id,
              existing
                ? { ...existing, name: environment.name }
                : checkingRemoteServerUpdateEntry(environment)
            ]
          })
        )
        set({ remoteServerUpdates: initial })
        const clientVersion = await window.api.updater.getVersion()
        await Promise.allSettled(
          environments.map(async (environment) => {
            const own = initial.get(environment.id)!
            const entry = await inspectRemoteServerUpdate(
              environment,
              clientVersion,
              createTransport(undefined, ownsEntry(get, own)),
              checkOptions
            )
            const previousEntry = previous.get(environment.id)
            // A passive check keeps the chat warning but cannot renew any confirmation.
            const keepOutcome =
              !checkOptions &&
              entry.phase === 'available' &&
              (previousEntry?.phase === 'failed' ||
                previousEntry?.phase === 'waiting' ||
                (previousEntry?.phase === 'available' &&
                  previousEntry.managedOverSsh &&
                  entry.managedOverSsh &&
                  previousEntry.error &&
                  (!previousEntry.updateAnyway || previousEntry.updateAnyway.legacyChatHandoff))) &&
              previousEntry.targetVersion === entry.targetVersion &&
              previousEntry.runtimeId === entry.runtimeId
            const next = keepOutcome
              ? {
                  ...entry,
                  phase: previousEntry.phase,
                  error: previousEntry.error,
                  updateAnyway: undefined
                }
              : entry
            replaceOwnEntry(get, set, own, next)
            void followWaitingEntry(get, set, next)
          })
        )
        set({
          remoteServerUpdatesLastCheckedAt: Date.now(),
          // After a default check, the dialog must dispatch for the targets it now displays.
          ...(checkOptions ? {} : { remoteServerUpdateCheckOptions: null })
        })
        return { revision, options: checkOptions }
      } catch (error) {
        // A failed check kept the old targets. Restore their track unless the dialog cleared it.
        if (checkOptions && get().remoteServerUpdateCheckOptions === checkOptions) {
          set({ remoteServerUpdateCheckOptions: previousCheckOptions })
        }
        throw error
      } finally {
        inFlight.runningCheck = undefined
        set({ remoteServerUpdatesChecking: false })
        runOwedRecheck(get, set)
      }
    },

    startRemoteServerUpdates: async (environmentIds, expectedCheck, startOptions) => {
      // A check in flight is about to replace the targets; starting now would act on a stale cohort.
      const state = get()
      if (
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
          !inFlight.runOwners.has(entry.environmentId) &&
          (selected.size === 0
            ? isRemoteServerBatchUpdatable(entry)
            : isRemoteServerUpdatable(entry) && selected.has(entry.environmentId)) &&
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
        remoteServerUpdatesRunning: true
      }))
      const runOwner = {}
      const release = (environmentId: string): void => {
        if (inFlight.runOwners.get(environmentId) === runOwner) {
          inFlight.runOwners.delete(environmentId)
        }
      }
      // Every row the batch owns, queued or finished, not just the ones running right now.
      for (const entry of entries) {
        const pinned = pairings.get(entry.environmentId)
        if (pinned !== undefined) {
          inFlight.batchPairings.set(entry.environmentId, pinned)
        }
        inFlight.runOwners.set(entry.environmentId, runOwner)
      }
      try {
        await runRemoteServerUpdateBatch(
          entries,
          MAX_CONCURRENT_REMOTE_SERVER_UPDATES,
          async (entry) => {
            let shown = queued.get(entry.environmentId)!
            const pastLiveTerminals = startOptions?.updateAnyway ? entry.updateAnyway : undefined
            const observer = createRemoteServerUpdateObserver(
              entry,
              createTransport(pairings, undefined, entry.runtimeId?.trim() || undefined)
            )
            const run = runRemoteServerUpdate(
              entry,
              observer.transport,
              (progress) => {
                observer.noteProgress(progress)
                replaceOwnEntry(get, set, shown, progress)
                shown = progress
              },
              {
                ...(checkOptions ? { checkOptions } : {}),
                ...(pastLiveTerminals ? { pastLiveTerminals } : {})
              }
            )
            try {
              await observer.watch(run, () => ownsEntry(get, shown)())
            } finally {
              // Before the batch ends, so a failed server can be retried while others still update.
              release(entry.environmentId)
            }
            void followWaitingEntry(get, set, shown)
          }
        )
      } finally {
        for (const entry of entries) {
          release(entry.environmentId)
          // A server still owned here is in a newer run, which pinned it again.
          if (!inFlight.runOwners.has(entry.environmentId)) {
            inFlight.batchPairings.delete(entry.environmentId)
          }
        }
        set({
          remoteServerUpdatesRunning: inFlight.runOwners.size > 0,
          remoteServerUpdatesLastCheckedAt: Date.now()
        })
        runOwedRecheck(get, set)
      }
    },

    recheckRepairedServers: async (restarted, checkOptions) => {
      await Promise.resolve()
      const owned = restarted.filter(([, own]) => ownsEntry(get, own)())
      // Async, so a synchronous throw also rejects into each row's catch.
      const clientVersion =
        owned.length > 0 ? (async () => window.api.updater.getVersion())() : undefined
      await Promise.all(
        owned.map(async ([environment, own]) => {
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
              error: errorMessage(error)
            }
          }
          replaceOwnEntry(get, set, own, next)
        })
      )
    }
  }
}
