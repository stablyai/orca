import type { StateCreator } from 'zustand'
import type { AppState } from '../../types'
import {
  isListedRemoteServer,
  type PublicKnownRuntimeEnvironment
} from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { UpdateCheckOptions } from '../../../../../shared/updater/update-status-types'
import {
  checkingRemoteServerUpdateEntry,
  inspectRemoteServerUpdate,
  runRemoteServerUpdate,
  type RemoteServerUpdateEntry
} from '../../../../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import { runRemoteServerUpdateBatch } from '@/runtime/hosts/updates/remote-server-update-batch'
import {
  createRemoteServerUpdatePublisher,
  type FencedEntry,
  type WriteFence
} from './remote-server-update-publisher'
import {
  isRemoteServerUpdateStale,
  remoteServersToRecheck
} from './remote-server-update-write-order'
import { pairingRevisionOf } from '../runtime-status/runtime-environment-peer-replacement'
import {
  isRemoteServerUpdateActionable,
  isRemoteServerUpdateWithdrawn
} from './remote-server-update-eligibility'

const MAX_CONCURRENT_REMOTE_SERVER_UPDATES = 2
// Results landing within this window of each other share one store write (each write copies the map).
const CHECK_PUBLISH_WINDOW_MS = 100

type CheckRun = { keepOnOffline: boolean; followUp: boolean; checkOptions?: UpdateCheckOptions }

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
  /** Re-reads one server's update state, e.g. after it came back as a new runtime. */
  recheckRemoteServerUpdate: (environmentId: string) => Promise<void>
}

export const createRemoteServerUpdatesSlice: StateCreator<
  AppState,
  [],
  [],
  RemoteServerUpdatesSlice
> = (set, get, store) => {
  const { writes, pairingOf, pairingChanges, mayPublish, transportFor, publish } =
    createRemoteServerUpdatePublisher(set, get)
  // A check that sampled the host before it changed runtime: re-check it once.
  const followUp = (environmentIds: Iterable<string>): void => {
    const state = get()
    for (const environmentId of environmentIds) {
      const entry = state.remoteServerUpdates.get(environmentId)
      if (
        entry &&
        isRemoteServerUpdateStale(entry, state.runtimeStatusByEnvironmentId.get(environmentId))
      ) {
        void get().recheckRemoteServerUpdate(environmentId)
      }
    }
  }
  const checkOne = async (
    environment: PublicKnownRuntimeEnvironment,
    fence: WriteFence,
    run: CheckRun
  ): Promise<void> => {
    const clientVersion = await window.api.updater.getVersion()
    const entry = await inspectRemoteServerUpdate(
      environment,
      clientVersion,
      transportFor(environment.id, fence),
      run.checkOptions
    )
    // Lost contact proves nothing about a known entry, but a fresh one must not stay "checking".
    const fresh = get().remoteServerUpdates.get(environment.id)?.phase === 'checking'
    if (entry.phase === 'offline' && run.keepOnOffline && !fresh) {
      return
    }
    publish([{ environmentId: environment.id, fence, entry }])
    if (run.followUp) {
      followUp([environment.id])
    }
  }
  // A re-pair under the same ID, or a removal and re-add, is another server: its entry starts over,
  // and a removed server's entry goes. Either claim ends the old pairing's update and checks.
  const reconcilePairings = (environments: readonly PublicKnownRuntimeEnvironment[]): void => {
    const { removed, repaired } = pairingChanges(get().remoteServerUpdates, environments)
    if (removed.length === 0 && repaired.length === 0) {
      return
    }
    for (const environmentId of removed) {
      writes.claim(environmentId, null)
    }
    const fences = repaired.map((environment) => {
      const pairing = pairingRevisionOf(environment)
      return { environment, fence: { claim: writes.claim(environment.id, pairing), pairing } }
    })
    set((state) => {
      const next = new Map(state.remoteServerUpdates)
      for (const environmentId of removed) {
        next.delete(environmentId)
      }
      for (const { environment } of fences) {
        next.set(environment.id, checkingRemoteServerUpdateEntry(environment))
      }
      return { remoteServerUpdates: next }
    })
    for (const { environment, fence } of fences) {
      void checkOne(environment, fence, { keepOnOffline: false, followUp: true })
    }
  }
  // Why: an update can land outside the update flow (Update anyway, a deferred update retried on
  // reconnect, one installed on the host); every surface reads this entry, so keep it current.
  let watching = false
  const watchRuntimeChanges = (): void => {
    if (watching) {
      return
    }
    watching = true
    store.subscribe((state, previous) => {
      if (state.runtimeEnvironments !== previous.runtimeEnvironments) {
        reconcilePairings(state.runtimeEnvironments)
      }
      if (state.runtimeStatusByEnvironmentId === previous.runtimeStatusByEnvironmentId) {
        return
      }
      for (const environmentId of remoteServersToRecheck(
        state.remoteServerUpdates,
        state.runtimeStatusByEnvironmentId,
        previous.runtimeStatusByEnvironmentId
      )) {
        void get().recheckRemoteServerUpdate(environmentId)
      }
    })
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
      watchRuntimeChanges()
      set({
        remoteServerUpdatesChecking: true,
        ...(checkOptions ? { remoteServerUpdateCheckOptions: checkOptions } : {})
      })
      // An update claimed after this mark outranks this refresh; everything else it owns and settles.
      const begun = writes.mark()
      const catalogAtRequest = get().runtimeEnvironments
      const results: FencedEntry[] = []
      let timer: number | null = null
      const flush = (): void => {
        if (timer !== null) {
          window.clearTimeout(timer)
          timer = null
        }
        if (results.length > 0) {
          publish(results.splice(0))
        }
      }
      const owned = new Map<string, WriteFence>()
      try {
        const listed = await window.api.runtimeEnvironments.list()
        // A catalog published while this list was in flight is newer; never replace it with this answer.
        if (get().runtimeEnvironments === catalogAtRequest) {
          get().setRuntimeEnvironments(listed)
        }
        const environments = get().runtimeEnvironments.filter(isListedRemoteServer)
        const previous = get().remoteServerUpdates
        const initial = new Map<string, RemoteServerUpdateEntry>()
        for (const environment of environments) {
          const pairing = pairingRevisionOf(environment)
          const existing = previous.get(environment.id)
          const recorded = writes.pairingOf(environment.id)
          const sameServer = existing !== undefined && (recorded == null || recorded === pairing)
          if (!sameServer || !writes.operationSince(environment.id, begun)) {
            owned.set(environment.id, { claim: writes.claim(environment.id, pairing), pairing })
          }
          initial.set(
            environment.id,
            sameServer
              ? { ...existing, name: environment.name }
              : checkingRemoteServerUpdateEntry(environment)
          )
        }
        set({ remoteServerUpdates: initial })
        const clientVersion = await window.api.updater.getVersion()
        await Promise.allSettled(
          environments.map(async (environment) => {
            const fence = owned.get(environment.id)
            if (!fence) {
              return
            }
            const entry = await inspectRemoteServerUpdate(
              environment,
              clientVersion,
              transportFor(environment.id, fence),
              checkOptions
            )
            results.push({ environmentId: environment.id, fence, entry })
            timer ??= window.setTimeout(flush, CHECK_PUBLISH_WINDOW_MS)
          })
        )
        flush()
        followUp(owned.keys())
        set({ remoteServerUpdatesLastCheckedAt: Date.now() })
      } finally {
        flush()
        set({ remoteServerUpdatesChecking: false })
      }
    },

    startRemoteServerUpdates: async (environmentIds) => {
      if (get().remoteServerUpdatesRunning) {
        return
      }
      const selected = new Set(environmentIds ?? [])
      const state = get()
      const checkOptions = state.remoteServerUpdateCheckOptions
      const entries = [...state.remoteServerUpdates.values()].filter(
        (entry) =>
          isRemoteServerUpdateActionable(
            entry,
            state.runtimeStatusByEnvironmentId.get(entry.environmentId)
          ) &&
          (selected.size === 0 || selected.has(entry.environmentId))
      )
      if (entries.length === 0) {
        return
      }
      // One claim per operation, bound to the pairing it was approved for.
      const operations = entries.map((entry) => {
        const pairing = pairingOf(state, entry.environmentId)
        const claim = writes.claimOperation(entry.environmentId, pairing)
        return { entry, fence: { claim, pairing } }
      })
      set((current) => {
        const next = new Map(current.remoteServerUpdates)
        for (const { entry } of operations) {
          next.set(entry.environmentId, { ...entry, phase: 'queued', error: null })
        }
        return { remoteServerUpdates: next, remoteServerUpdatesRunning: true }
      })
      try {
        await runRemoteServerUpdateBatch(
          operations,
          MAX_CONCURRENT_REMOTE_SERVER_UPDATES,
          async ({ entry, fence }) => {
            const { environmentId } = entry
            const current = get()
            if (!mayPublish(current, environmentId, fence)) {
              return
            }
            // Revoked or replaced while queued: put the entry back as it was, without starting.
            if (
              isRemoteServerUpdateWithdrawn(current.runtimeStatusByEnvironmentId.get(environmentId))
            ) {
              publish([{ environmentId, fence, entry }])
              return
            }
            await runRemoteServerUpdate(
              entry,
              transportFor(environmentId, fence),
              (progress) => publish([{ environmentId, fence, entry: progress }]),
              checkOptions ? { checkOptions } : undefined
            )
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
      const pairing = pairingRevisionOf(environment)
      const fence = { claim: writes.claim(environmentId, pairing), pairing }
      await checkOne(environment, fence, { keepOnOffline: true, followUp: false })
    }
  }
}
