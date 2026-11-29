import type { StateCreator } from 'zustand'
import type { AppState } from '../../types'
import {
  isListedRemoteServer,
  type PublicKnownRuntimeEnvironment
} from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { UpdateCheckOptions } from '../../../../../shared/updater/update-status-types'
import {
  checkingRemoteServerUpdateEntry,
  runRemoteServerUpdate,
  type RemoteServerUpdateEntry
} from '../../../../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import { runRemoteServerUpdateBatch } from '@/runtime/hosts/updates/remote-server-update-batch'
import {
  createRemoteServerUpdatePublisher,
  type CheckItem,
  type FencedEntry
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
> = (set, get, store) => {
  const { writes, pairingOf, pairingChanges, mayPublish, transportFor, publish, runChecks } =
    createRemoteServerUpdatePublisher(set, get)
  // A published check that sampled the host before it changed runtime: re-check it once, for
  // the same pairing and with the same options, only if its fence still owns the entry.
  const followUp = (published: readonly FencedEntry[], checkOptions?: UpdateCheckOptions): void => {
    for (const { environmentId, fence } of published) {
      const state = get()
      const entry = state.remoteServerUpdates.get(environmentId)
      if (
        entry &&
        mayPublish(state, environmentId, fence) &&
        isRemoteServerUpdateStale(entry, state.runtimeStatusByEnvironmentId.get(environmentId))
      ) {
        void recheck(environmentId, fence.pairing, checkOptions)
      }
    }
  }
  const recheck = async (
    environmentId: string,
    pairing: number | null,
    checkOptions?: UpdateCheckOptions
  ): Promise<void> => {
    const environment = get().runtimeEnvironments.find((entry) => entry.id === environmentId)
    // A re-pair since is another server; reconcilePairings starts its entry over.
    if (
      !environment ||
      !get().remoteServerUpdates.has(environmentId) ||
      pairing !== pairingRevisionOf(environment)
    ) {
      return
    }
    const fence = { claim: writes.claim(environmentId, pairing), pairing }
    await runChecks([{ environment, fence }], { keepOnOffline: true, checkOptions })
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
    const checkOptions = get().remoteServerUpdateCheckOptions ?? undefined
    void runChecks(fences, {
      keepOnOffline: false,
      checkOptions,
      onPublished: (published) => followUp(published, checkOptions)
    })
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
        const environment = state.runtimeEnvironments.find((entry) => entry.id === environmentId)
        const options = state.remoteServerUpdateCheckOptions ?? undefined
        void recheck(environmentId, environment ? pairingRevisionOf(environment) : null, options)
      }
    })
  }

  let refreshInFlight: Promise<void> | null = null
  let refreshActive = false
  let refreshQueued = false
  let queuedOptions: UpdateCheckOptions | undefined

  const runRefreshPass = async (checkOptions: UpdateCheckOptions | undefined): Promise<void> => {
    watchRuntimeChanges()
    set({
      remoteServerUpdatesChecking: true,
      ...(checkOptions ? { remoteServerUpdateCheckOptions: checkOptions } : {})
    })
    // An update that claimed a server after this mark, and still owns it, outranks this refresh;
    // every other listed server this refresh owns and settles before it returns.
    const begun = writes.mark()
    get().setRuntimeEnvironments(await get().listRuntimeEnvironments())
    const environments = get().runtimeEnvironments.filter(isListedRemoteServer)
    const previous = get().remoteServerUpdates
    const owned: CheckItem[] = []
    const initial = new Map<string, RemoteServerUpdateEntry>()
    for (const environment of environments) {
      const pairing = pairingRevisionOf(environment)
      const existing = previous.get(environment.id)
      const recorded = writes.pairingOf(environment.id)
      const sameServer = existing !== undefined && (recorded == null || recorded === pairing)
      if (!sameServer || !writes.operationSince(environment.id, begun)) {
        owned.push({
          environment,
          fence: { claim: writes.claim(environment.id, pairing), pairing }
        })
      }
      initial.set(
        environment.id,
        sameServer
          ? { ...existing, name: environment.name }
          : checkingRemoteServerUpdateEntry(environment)
      )
    }
    set({ remoteServerUpdates: initial })
    await runChecks(owned, {
      keepOnOffline: false,
      checkOptions,
      onPublished: (published) => followUp(published, checkOptions)
    })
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
    }
  }
}
