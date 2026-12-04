import type { StateCreator } from 'zustand'
import type { AppState } from '../../types'
import type { RemoteServerUpdaterSnapshot } from '../../../../../shared/remote-runtime/host-catalog/remote-server-update'
import { isListedRemoteServer } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { RuntimeRpcResponse } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { UpdateCheckOptions } from '../../../../../shared/updater/update-status-types'
import { unwrapRuntimeRpcResult } from '@/runtime/rpc/calls/runtime-rpc-result'
import {
  inspectRemoteServerUpdate,
  runRemoteServerUpdate,
  type RemoteServerUpdateEntry,
  type RemoteServerUpdateTransport
} from '../../../../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import { remoteServerUpdateErrorMessage } from '@/runtime/hosts/updates/remote-server-update-errors'
import { runRemoteServerUpdateBatch } from '@/runtime/hosts/updates/remote-server-update-batch'
import {
  mergeDeferredRemoteServerUpdateCheck,
  planRemoteServerUpdateRefresh,
  remoteServerUpdateCheckCovers,
  type RemoteServerUpdateCheck
} from './remote-server-update-check-coverage'
import {
  isRemoteServerUpdateActionable,
  isRemoteServerUpdateWithdrawn
} from './remote-server-update-eligibility'
import { attemptOf, reconcileObservedRemoteServerUpdate } from './remote-server-update-reconcile'
import {
  createRemoteServerUpdateRefreshQueue,
  type RemoteServerUpdateRefreshMode,
  type RemoteServerUpdateRefreshPassOutcome
} from './remote-server-update-refresh-queue'

const MAX_CONCURRENT_REMOTE_SERVER_UPDATES = 2

const UPDATE_RUNNING_PHASES: ReadonlySet<RemoteServerUpdateEntry['phase']> = new Set([
  'queued',
  'checking-update',
  'downloading',
  'restarting'
])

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

export type { RemoteServerUpdateCheck } from './remote-server-update-check-coverage'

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
    options?: UpdateCheckOptions,
    mode?: RemoteServerUpdateRefreshMode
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
> = (set, get) => {
  const runRefreshPass = async (
    checkOptions: UpdateCheckOptions | undefined,
    environmentIds: ReadonlySet<string> | null,
    preserveFailureDetails: boolean
  ): Promise<RemoteServerUpdateRefreshPassOutcome<RemoteServerUpdateCheck>> => {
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
      get().setRuntimeEnvironments(listed)
      const environments = listed.filter(isListedRemoteServer)
      const needsClientVersion = environments.some((environment) => {
        if (environmentIds !== null && !environmentIds.has(environment.id)) {
          return false
        }
        const existing = get().remoteServerUpdates.get(environment.id)
        return !existing || !UPDATE_RUNNING_PHASES.has(existing.phase)
      })
      // Read the desktop version before publishing checking placeholders so a version lookup
      // rejection never strands incomplete checking rows in the store.
      const clientVersion = needsClientVersion ? await window.api.updater.getVersion() : null
      const previous = get().remoteServerUpdates
      const { targetedEnvironments, skippedExplicitIds, initial, changed } =
        planRemoteServerUpdateRefresh({
          environments,
          previous,
          environmentIds,
          runningPhases: UPDATE_RUNNING_PHASES,
          checkOptions,
          batchRunning: get().remoteServerUpdatesRunning
        })
      const checkedIds = new Set<string>()
      if (changed || initial.size !== previous.size) {
        set({ remoteServerUpdates: initial })
      }
      if (targetedEnvironments.length > 0 && clientVersion !== null) {
        await Promise.allSettled(
          targetedEnvironments.map(async (environment) => {
            const observed = await inspectRemoteServerUpdate(
              environment,
              clientVersion,
              transport,
              checkOptions
            )
            let deferred = false
            let skipped = false
            set((state) => {
              const existing = state.remoteServerUpdates.get(environment.id)
              if (existing && UPDATE_RUNNING_PHASES.has(existing.phase)) {
                skipped = true
                deferred = Boolean(checkOptions && state.remoteServerUpdatesRunning)
                return state
              }
              const entry = reconcileObservedRemoteServerUpdate(
                existing,
                observed,
                checkOptions,
                preserveFailureDetails,
                state.remoteServerUpdateCheckOptions !== null
              )
              if (entry === existing) {
                return state
              }
              const next = new Map(state.remoteServerUpdates)
              next.set(environment.id, entry)
              return { remoteServerUpdates: next }
            })
            if (deferred) {
              skippedExplicitIds.push(environment.id)
            } else if (!skipped) {
              checkedIds.add(environment.id)
            }
          })
        )
      }
      if (targetedEnvironments.length > 0 || skippedExplicitIds.length === 0) {
        set({
          remoteServerUpdatesLastCheckedAt: Date.now(),
          // After a default check, the dialog must dispatch for the targets it now displays.
          ...(!checkOptions && !preserveFailureDetails && environmentIds === null
            ? { remoteServerUpdateCheckOptions: null }
            : {})
        })
      }
      return {
        result: {
          revision,
          options: checkOptions,
          fullInventory: environmentIds === null && checkedIds.size === environments.length,
          checkedEnvironmentIds: [...checkedIds]
        },
        deferredIds: skippedExplicitIds
      }
    } catch (error) {
      // A failed check kept the old targets. Restore their track unless the dialog cleared it.
      if (checkOptions && get().remoteServerUpdateCheckOptions === checkOptions) {
        set({ remoteServerUpdateCheckOptions: previousCheckOptions })
      }
      throw error
    }
  }

  const refreshQueue = createRemoteServerUpdateRefreshQueue<RemoteServerUpdateCheck>({
    isBatchRunning: () => get().remoteServerUpdatesRunning,
    isChecking: () => get().remoteServerUpdatesChecking,
    runPass: runRefreshPass,
    mergeDeferredResult: (first, followUp, wasFullPass) =>
      mergeDeferredRemoteServerUpdateCheck(first, followUp, wasFullPass, get().runtimeEnvironments),
    onIdle: () => set({ remoteServerUpdatesChecking: false })
  })

  return {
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

    refreshRemoteServerUpdates: (options, mode) => refreshQueue.request(options, mode),

    startRemoteServerUpdates: async (environmentIds, expectedCheck) => {
      const state = get()
      // A check in flight is about to replace the targets; UI-driven starts bound to a check wait for it.
      if (
        state.remoteServerUpdatesRunning ||
        (expectedCheck &&
          (state.remoteServerUpdatesChecking ||
            expectedCheck.revision !== state.remoteServerUpdatesCheckRevision))
      ) {
        return
      }
      const selected = new Set(environmentIds ?? [])
      const checkOptions = expectedCheck
        ? expectedCheck.options
        : state.remoteServerUpdateCheckOptions
      const entries = [...state.remoteServerUpdates.values()].filter(
        (entry) =>
          isRemoteServerUpdateActionable(
            entry,
            state.runtimeStatusByEnvironmentId.get(entry.environmentId)
          ) &&
          (selected.size === 0 || selected.has(entry.environmentId)) &&
          // Only servers this check observed: an unchecked one's target and sessions are stale.
          remoteServerUpdateCheckCovers(expectedCheck, entry.environmentId)
      )
      if (entries.length === 0) {
        return
      }
      set((current) => {
        const next = new Map(current.remoteServerUpdates)
        for (const entry of entries) {
          next.set(entry.environmentId, { ...attemptOf(entry), phase: 'queued', error: null })
        }
        return { remoteServerUpdates: next, remoteServerUpdatesRunning: true }
      })
      try {
        await runRemoteServerUpdateBatch(
          entries,
          MAX_CONCURRENT_REMOTE_SERVER_UPDATES,
          async (entry) => {
            const current = get()
            if (
              isRemoteServerUpdateWithdrawn(
                current.runtimeStatusByEnvironmentId.get(entry.environmentId)
              )
            ) {
              set((latest) => {
                const next = new Map(latest.remoteServerUpdates)
                next.set(entry.environmentId, entry)
                return { remoteServerUpdates: next }
              })
              return
            }
            await runRemoteServerUpdate(
              attemptOf(entry),
              transport,
              (progress) => {
                set((latest) => {
                  const next = new Map(latest.remoteServerUpdates)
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
        refreshQueue.drainAfterBatch()
      }
    }
  }
}
