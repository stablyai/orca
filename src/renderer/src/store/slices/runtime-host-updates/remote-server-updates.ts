import type { StateCreator } from 'zustand'
import type { AppState } from '../../types'
import type { RemoteServerUpdaterSnapshot } from '../../../../../shared/remote-runtime/host-catalog/remote-server-update'
import { isListedRemoteServer } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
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

function callRemoteUpdater<TResult>(
  environmentId: string,
  method: string,
  params?: unknown,
  timeoutMs = 15_000
): Promise<TResult> {
  return window.api.runtimeEnvironments
    .call({ selector: environmentId, method, params, timeoutMs })
    .then((response) => unwrapRuntimeRpcResult(response as RuntimeRpcResponse<TResult>))
}

const transport: RemoteServerUpdateTransport = {
  getRuntimeStatus: (environmentId, timeoutMs, options) =>
    window.api.runtimeEnvironments
      .getStatus({ selector: environmentId, timeoutMs, ...options })
      .then((response) => unwrapRuntimeRpcResult<RuntimeStatus>(response)),
  getUpdaterStatus: (environmentId, timeoutMs) =>
    callRemoteUpdater<RemoteServerUpdaterSnapshot>(
      environmentId,
      'updater.getStatus',
      undefined,
      timeoutMs
    ),
  check: (environmentId, options) =>
    callRemoteUpdater<RemoteServerUpdaterSnapshot>(environmentId, 'updater.check', options),
  download: (environmentId) =>
    callRemoteUpdater<RemoteServerUpdaterSnapshot>(environmentId, 'updater.download'),
  install: (environmentId, options) => callRemoteUpdater(environmentId, 'updater.install', options),
  wait: (milliseconds) => new Promise((resolve) => window.setTimeout(resolve, milliseconds)),
  describeError: remoteServerUpdateErrorMessage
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
  refreshRemoteServerUpdates: (
    options?: UpdateCheckOptions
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
          // Only an explicit check or a changed offer retires a failed update and its error.
          const keepFailure =
            !checkOptions &&
            entry.phase === 'available' &&
            previousEntry?.phase === 'failed' &&
            previousEntry.targetVersion === entry.targetVersion
          set((state) => {
            const next = new Map(state.remoteServerUpdates)
            next.set(
              environment.id,
              keepFailure ? { ...entry, phase: 'failed', error: previousEntry.error } : entry
            )
            return { remoteServerUpdates: next }
          })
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
        (selected.size === 0 || selected.has(entry.environmentId))
    )
    if (entries.length === 0) {
      return
    }
    set((state) => {
      const next = new Map(state.remoteServerUpdates)
      for (const entry of entries) {
        next.set(entry.environmentId, { ...entry, phase: 'queued', error: null })
      }
      return { remoteServerUpdates: next, remoteServerUpdatesRunning: true }
    })
    try {
      await runRemoteServerUpdateBatch(
        entries,
        MAX_CONCURRENT_REMOTE_SERVER_UPDATES,
        async (entry) => {
          await runRemoteServerUpdate(
            entry,
            transport,
            (progress) => {
              set((state) => {
                const next = new Map(state.remoteServerUpdates)
                next.set(entry.environmentId, progress)
                return { remoteServerUpdates: next }
              })
            },
            checkOptions ? { checkOptions } : undefined
          )
        }
      )
    } finally {
      set({ remoteServerUpdatesRunning: false, remoteServerUpdatesLastCheckedAt: Date.now() })
    }
  }
})
