import type { StateCreator } from 'zustand'
import type { AppState } from '../../types'
import { isRuntimeHostPairingRefused } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { RemoteServerUpdaterSnapshot } from '../../../../../shared/remote-runtime/host-catalog/remote-server-update'
import {
  isListedRemoteServer,
  type PublicKnownRuntimeEnvironment
} from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { RuntimeRpcResponse } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { UpdateCheckOptions } from '../../../../../shared/updater/update-status-types'
import { unwrapRuntimeRpcResult } from '@/runtime/rpc/calls/runtime-rpc-result'
import {
  checkingRemoteServerUpdateEntry,
  inspectRemoteServerUpdate,
  runRemoteServerUpdate,
  type RemoteServerUpdateEntry,
  type RemoteServerUpdateTransport
} from '../../../../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import { remoteServerUpdateErrorMessage } from '@/runtime/hosts/updates/remote-server-update-errors'
import { runRemoteServerUpdateBatch } from '@/runtime/hosts/updates/remote-server-update-batch'

const MAX_CONCURRENT_REMOTE_SERVER_UPDATES = 2

/** With `pairings`, the host refuses updater calls for a server re-paired since they were read. */
function createTransport(pairings?: ReadonlyMap<string, number>): RemoteServerUpdateTransport {
  const callUpdater = <TResult>(
    environmentId: string,
    method: string,
    params?: unknown,
    timeoutMs = 15_000
  ): Promise<TResult> =>
    window.api.runtimeEnvironments
      .call({
        selector: environmentId,
        method,
        params,
        timeoutMs,
        expectedEnvironmentPairingRevision: pairings?.get(environmentId)
      })
      .then((response) => unwrapRuntimeRpcResult(response as RuntimeRpcResponse<TResult>))
  return {
    getRuntimeStatus: (environmentId, timeoutMs, options) =>
      window.api.runtimeEnvironments
        .getStatus({ selector: environmentId, timeoutMs, ...options })
        .then((response) => unwrapRuntimeRpcResult<RuntimeStatus>(response)),
    getUpdaterStatus: (environmentId, timeoutMs) =>
      callUpdater<RemoteServerUpdaterSnapshot>(
        environmentId,
        'updater.getStatus',
        undefined,
        timeoutMs
      ),
    check: (environmentId, options) =>
      callUpdater<RemoteServerUpdaterSnapshot>(environmentId, 'updater.check', options),
    download: (environmentId) =>
      callUpdater<RemoteServerUpdaterSnapshot>(environmentId, 'updater.download'),
    install: (environmentId, options) => callUpdater(environmentId, 'updater.install', options),
    wait: (milliseconds) => new Promise((resolve) => window.setTimeout(resolve, milliseconds)),
    describeError: remoteServerUpdateErrorMessage
  }
}

const transport = createTransport()

type SetUpdates = (
  update: (state: AppState) => AppState | Pick<AppState, 'remoteServerUpdates'>
) => void

/**
 * A check or update may only replace the entry it put there. A re-pair, a removal or a newer check
 * swaps that entry, which ends the older writer's say whatever order catalogs arrive in.
 */
function replaceOwnEntry(
  set: SetUpdates,
  own: RemoteServerUpdateEntry,
  next: RemoteServerUpdateEntry
): void {
  set((state) => {
    if (state.remoteServerUpdates.get(own.environmentId) !== own) {
      return state
    }
    const entries = new Map(state.remoteServerUpdates)
    entries.set(own.environmentId, next)
    return { remoteServerUpdates: entries }
  })
}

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
  setRemoteServerUpdateDialogOpen: (open: boolean) => void
  /** For servers the catalog just dropped or re-paired: their entries described the old pairing. */
  forgetRemoteServerUpdates: (environmentIds: readonly string[]) => void
  refreshRemoteServerUpdates: (
    options?: UpdateCheckOptions,
    behavior?: { preserveFailureDetails: boolean }
  ) => Promise<RemoteServerUpdateCheck | undefined>
  startRemoteServerUpdates: (
    environmentIds?: readonly string[],
    expectedCheck?: RemoteServerUpdateCheck
  ) => Promise<void>
}

export const createRemoteServerUpdatesSlice: StateCreator<
  AppState,
  [],
  [],
  RemoteServerUpdatesSlice
> = (set, get) => ({
  remoteServerUpdates: new Map(),
  remoteServerUpdateCheckOptions: null,
  remoteServerUpdatesCheckRevision: 0,
  remoteServerUpdatesChecking: false,
  remoteServerUpdatesRunning: false,
  remoteServerUpdateDialogOpen: false,
  remoteServerUpdateDialogOpeningId: 0,
  remoteServerUpdatesLastCheckedAt: null,

  setRemoteServerUpdateDialogOpen: (open) =>
    set((state) => ({
      remoteServerUpdateDialogOpen: open,
      remoteServerUpdateDialogOpeningId:
        state.remoteServerUpdateDialogOpeningId +
        (open === state.remoteServerUpdateDialogOpen ? 0 : 1),
      ...(open ? {} : { remoteServerUpdateCheckOptions: null })
    })),

  refreshRemoteServerUpdates: async (options, behavior) => {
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
    // Even a failed re-check invalidates the last successful check's targets.
    const previousCheckOptions = get().remoteServerUpdateCheckOptions
    const revision = get().remoteServerUpdatesCheckRevision + 1
    set({
      remoteServerUpdatesChecking: true,
      remoteServerUpdatesCheckRevision: revision,
      ...(checkOptions ? { remoteServerUpdateCheckOptions: checkOptions } : {})
    })
    try {
      const listed = await window.api.runtimeEnvironments.list()
      const environments = listed.filter(isListedRemoteServer)
      get().setRuntimeEnvironments(listed)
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
          const entry = await inspectRemoteServerUpdate(
            environment,
            clientVersion,
            transport,
            checkOptions
          )
          const previousEntry = previous.get(environment.id)
          const keepFailure =
            behavior?.preserveFailureDetails &&
            entry.phase === 'available' &&
            previousEntry?.phase === 'failed' &&
            previousEntry.targetVersion === entry.targetVersion
          replaceOwnEntry(
            set,
            initial.get(environment.id)!,
            keepFailure ? { ...entry, phase: 'failed', error: previousEntry.error } : entry
          )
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
      set({ remoteServerUpdatesChecking: false })
    }
  },

  startRemoteServerUpdates: async (environmentIds, expectedCheck) => {
    // A check in flight is about to replace the targets; starting now would act on a stale cohort.
    const state = get()
    if (
      state.remoteServerUpdatesRunning ||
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
        (entry.phase === 'available' || entry.phase === 'failed') &&
        (selected.size === 0 || selected.has(entry.environmentId)) &&
        !isRuntimeHostPairingRefused(state.runtimeStatusByEnvironmentId.get(entry.environmentId))
    )
    if (entries.length === 0) {
      return
    }
    const pairings = new Map(
      state.runtimeEnvironments.map((environment) => [
        environment.id,
        environment.pairingRevision ?? environment.createdAt
      ])
    )
    const batchTransport = createTransport(pairings)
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
    try {
      await runRemoteServerUpdateBatch(
        entries,
        MAX_CONCURRENT_REMOTE_SERVER_UPDATES,
        async (entry) => {
          let shown = queued.get(entry.environmentId)!
          await runRemoteServerUpdate(
            entry,
            batchTransport,
            (progress) => {
              replaceOwnEntry(set, shown, progress)
              shown = progress
            },
            checkOptions ? { checkOptions } : undefined
          )
        }
      )
    } finally {
      set({ remoteServerUpdatesRunning: false, remoteServerUpdatesLastCheckedAt: Date.now() })
    }
  },

  forgetRemoteServerUpdates: (environmentIds) => {
    const entries = new Map(get().remoteServerUpdates)
    const restarted: [PublicKnownRuntimeEnvironment, RemoteServerUpdateEntry][] = []
    for (const id of environmentIds) {
      if (!entries.has(id)) {
        continue
      }
      const environment = get().runtimeEnvironments.find((item) => item.id === id)
      if (environment && isListedRemoteServer(environment)) {
        // Still listed, so re-paired: the new pairing starts from its own check.
        const placeholder = checkingRemoteServerUpdateEntry(environment)
        entries.set(id, placeholder)
        restarted.push([environment, placeholder])
      } else {
        entries.delete(id)
      }
    }
    if (entries.size === get().remoteServerUpdates.size && restarted.length === 0) {
      return
    }
    set({ remoteServerUpdates: entries })
    if (restarted.length > 0) {
      // The track the other rows were checked on, so Update installs what this row shows.
      const checkOptions = get().remoteServerUpdateCheckOptions ?? undefined
      void window.api.updater
        .getVersion()
        .then((clientVersion) =>
          Promise.all(
            restarted.map(async ([environment, placeholder]) =>
              replaceOwnEntry(
                set,
                placeholder,
                await inspectRemoteServerUpdate(environment, clientVersion, transport, checkOptions)
              )
            )
          )
        )
        .catch(() => {})
    }
  }
})
