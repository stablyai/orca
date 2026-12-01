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
  install: (environmentId) => callRemoteUpdater(environmentId, 'updater.install'),
  wait: (milliseconds) => new Promise((resolve) => window.setTimeout(resolve, milliseconds)),
  describeError: remoteServerUpdateErrorMessage
}

export type RemoteServerUpdatesSlice = {
  remoteServerUpdates: Map<string, RemoteServerUpdateEntry>
  remoteServerUpdateCheckOptions: UpdateCheckOptions | null
  remoteServerUpdatesChecking: boolean
  remoteServerUpdatesRunning: boolean
  remoteServerUpdateDialogOpen: boolean
  remoteServerUpdatesLastCheckedAt: number | null
  setRemoteServerUpdateDialogOpen: (open: boolean) => void
  refreshRemoteServerUpdates: (options?: UpdateCheckOptions) => Promise<void>
  startRemoteServerUpdates: (environmentIds?: readonly string[]) => Promise<void>
}

export const createRemoteServerUpdatesSlice: StateCreator<
  AppState,
  [],
  [],
  RemoteServerUpdatesSlice
> = (set, get) => {
  let refreshInFlight: Promise<void> | null = null
  let refreshActive = false
  let refreshQueued = false
  let queuedOptions: UpdateCheckOptions | undefined

  const runRefreshPass = async (checkOptions: UpdateCheckOptions | undefined): Promise<void> => {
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
        set((state) => {
          const next = new Map(state.remoteServerUpdates)
          next.set(environment.id, entry)
          return { remoteServerUpdates: next }
        })
      })
    )
    set({ remoteServerUpdatesLastCheckedAt: Date.now() })
  }

  return {
    remoteServerUpdates: new Map(),
    remoteServerUpdateCheckOptions: null,
    remoteServerUpdatesChecking: false,
    remoteServerUpdatesRunning: false,
    remoteServerUpdateDialogOpen: false,
    remoteServerUpdatesLastCheckedAt: null,

    setRemoteServerUpdateDialogOpen: (open) =>
      set({
        remoteServerUpdateDialogOpen: open,
        ...(open ? {} : { remoteServerUpdateCheckOptions: null })
      }),

    refreshRemoteServerUpdates: async (options) => {
      if (get().remoteServerUpdatesRunning) {
        return
      }
      if (refreshActive) {
        // Queue at most one follow-up pass so a post-update refresh is not dropped while checking.
        refreshQueued = true
        queuedOptions = options ?? queuedOptions
        return refreshInFlight ?? Promise.resolve()
      }
      if (get().remoteServerUpdatesChecking) {
        return
      }
      refreshActive = true
      const run = (async () => {
        let nextOptions = options
        let lastError: unknown
        let hasError = false
        try {
          for (;;) {
            const checkOptions = nextOptions
              ? {
                  includePrerelease: Boolean(nextOptions.includePrerelease),
                  includePerfPrerelease: Boolean(nextOptions.includePerfPrerelease)
                }
              : undefined
            set({
              remoteServerUpdatesChecking: true,
              ...(checkOptions ? { remoteServerUpdateCheckOptions: checkOptions } : {})
            })
            try {
              await runRefreshPass(checkOptions)
              hasError = false
              lastError = undefined
            } catch (error) {
              hasError = true
              lastError = error
            }
            if (!refreshQueued || get().remoteServerUpdatesRunning) {
              break
            }
            refreshQueued = false
            nextOptions = queuedOptions
            queuedOptions = undefined
          }
        } finally {
          refreshActive = false
          refreshInFlight = null
          refreshQueued = false
          queuedOptions = undefined
          set({ remoteServerUpdatesChecking: false })
        }
        if (hasError) {
          throw lastError
        }
      })()
      refreshInFlight = run
      return run
    },

    startRemoteServerUpdates: async (environmentIds) => {
      if (get().remoteServerUpdatesRunning) {
        return
      }
      const selected = new Set(environmentIds ?? [])
      const checkOptions = get().remoteServerUpdateCheckOptions
      const entries = [...get().remoteServerUpdates.values()].filter(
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
        // Refresh the shared entries once the update settles, whether it succeeded or failed.
        void get()
          .refreshRemoteServerUpdates()
          .catch(() => {})
      }
    }
  }
}
