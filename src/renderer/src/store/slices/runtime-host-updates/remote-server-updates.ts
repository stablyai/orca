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
import {
  createRemoteServerUpdateWriteOrder,
  remoteServerPairingKey
} from './remote-server-update-write-order'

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
  /** Reads one server's update state once more, after an update to it settled. */
  recheckRemoteServerUpdate: (environmentId: string) => Promise<void>
}

export const createRemoteServerUpdatesSlice: StateCreator<
  AppState,
  [],
  [],
  RemoteServerUpdatesSlice
> = (set, get) => {
  const writes = createRemoteServerUpdateWriteOrder()
  const writeEntry = (entry: RemoteServerUpdateEntry) => {
    writes.write(entry.environmentId)
    set((state) => {
      const next = new Map(state.remoteServerUpdates)
      next.set(entry.environmentId, entry)
      return { remoteServerUpdates: next }
    })
  }
  const pairingKeyOf = (environmentId: string): string | null => {
    const environment = get().runtimeEnvironments.find((entry) => entry.id === environmentId)
    return environment ? remoteServerPairingKey(environment) : null
  }
  // The host's current verified runtime when it differs from what the entry saw.
  const hostMovedOn = (entry: RemoteServerUpdateEntry): boolean => {
    const runtimeId =
      get().runtimeStatusByEnvironmentId.get(entry.environmentId)?.status?.runtimeId ?? null
    return runtimeId !== null && runtimeId !== entry.runtimeId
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
      if (get().remoteServerUpdatesChecking || get().remoteServerUpdatesRunning) {
        return
      }
      const checkOptions = options
        ? {
            includePrerelease: Boolean(options.includePrerelease),
            includePerfPrerelease: Boolean(options.includePerfPrerelease)
          }
        : undefined
      set({
        remoteServerUpdatesChecking: true,
        ...(checkOptions ? { remoteServerUpdateCheckOptions: checkOptions } : {})
      })
      try {
        const listed = await window.api.runtimeEnvironments.list()
        const environments = listed.filter(isListedRemoteServer)
        get().setRuntimeEnvironments(listed)
        const previous = get().remoteServerUpdates
        const listedIds = new Set(environments.map((environment) => environment.id))
        for (const environmentId of previous.keys()) {
          // Removed: whatever is still out for it must not write into a later re-added entry.
          if (!listedIds.has(environmentId)) {
            writes.write(environmentId)
          }
        }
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
            writeEntry(entry)
          })
        )
        set({ remoteServerUpdatesLastCheckedAt: Date.now() })
      } finally {
        set({ remoteServerUpdatesChecking: false })
      }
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
          writes.write(entry.environmentId)
          next.set(entry.environmentId, { ...entry, phase: 'queued', error: null })
        }
        return { remoteServerUpdates: next, remoteServerUpdatesRunning: true }
      })
      try {
        await runRemoteServerUpdateBatch(
          entries,
          MAX_CONCURRENT_REMOTE_SERVER_UPDATES,
          async (entry) => {
            const settled = await runRemoteServerUpdate(
              entry,
              transport,
              writeEntry,
              checkOptions ? { checkOptions } : undefined
            )
            // The host may have come back as another runtime while this update ran, even if
            // the update then failed; read it once more so the entry describes the host now.
            if (hostMovedOn(settled)) {
              void get().recheckRemoteServerUpdate(entry.environmentId)
            }
          }
        )
      } finally {
        set({ remoteServerUpdatesRunning: false, remoteServerUpdatesLastCheckedAt: Date.now() })
      }
    },

    recheckRemoteServerUpdate: async (environmentId) => {
      const environment = get().runtimeEnvironments.find((entry) => entry.id === environmentId)
      if (!environment || !get().remoteServerUpdates.has(environmentId)) {
        return
      }
      // Fenced by this check and the pairing: a later write or a re-pair wins.
      const check = writes.begin(environmentId, remoteServerPairingKey(environment))
      let entry: RemoteServerUpdateEntry
      try {
        const clientVersion = await window.api.updater.getVersion()
        entry = await inspectRemoteServerUpdate(environment, clientVersion, transport)
      } catch {
        // The check could not run (e.g. this app's version was unreadable): no evidence.
        return
      }
      // An unreachable host proves nothing new; keep what the entry says.
      if (
        entry.phase === 'offline' ||
        !writes.stillCurrent(check, pairingKeyOf(environmentId)) ||
        !get().remoteServerUpdates.has(environmentId)
      ) {
        return
      }
      writeEntry(entry)
    }
  }
}
