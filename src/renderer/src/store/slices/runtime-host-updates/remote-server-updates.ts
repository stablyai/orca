import type { StateCreator } from 'zustand'
import type { AppState } from '../../types'
import { isListedRemoteServer } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { UpdateCheckOptions } from '../../../../../shared/updater/update-status-types'
import {
  checkingRemoteServerUpdateEntry,
  runRemoteServerUpdate,
  type RemoteServerUpdateEntry
} from '../../../../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import { runRemoteServerUpdateBatch } from '@/runtime/hosts/updates/remote-server-update-batch'
import { createRemoteServerUpdatePublisher, type CheckItem } from './remote-server-update-publisher'
import { pairingRevisionOf } from '../runtime-status/runtime-environment-peer-replacement'
import {
  mergeDeferredRemoteServerUpdateCheck,
  remoteServerUpdateCheckCovers,
  type RemoteServerUpdateCheck
} from './remote-server-update-check-coverage'
import {
  isRemoteServerUpdateActionable,
  isRemoteServerUpdateWithdrawn
} from './remote-server-update-eligibility'
import { attemptOf } from './remote-server-update-reconcile'
import {
  createRemoteServerUpdateRefreshQueue,
  type RemoteServerUpdateRefreshMode,
  type RemoteServerUpdateRefreshPassOutcome
} from './remote-server-update-refresh-queue'

const MAX_CONCURRENT_REMOTE_SERVER_UPDATES = 2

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
> = (set, get, store) => {
  const {
    writes,
    pairingOf,
    mayPublish,
    transportFor,
    publish,
    runChecks,
    followUp,
    withForegroundCatalogRefresh,
    watchRuntimeChanges
  } = createRemoteServerUpdatePublisher(set, get, store)

  const runRefreshPass = async (
    checkOptions: UpdateCheckOptions | undefined,
    environmentIds: ReadonlySet<string> | null,
    preserveFailureDetails: boolean
  ): Promise<RemoteServerUpdateRefreshPassOutcome<RemoteServerUpdateCheck>> => {
    watchRuntimeChanges()
    // Even a failed re-check invalidates the last successful check's targets.
    const previousCheckOptions = get().remoteServerUpdateCheckOptions
    const revision = get().remoteServerUpdatesCheckRevision + 1
    set({
      remoteServerUpdatesChecking: true,
      remoteServerUpdatesCheckRevision: revision,
      ...(checkOptions ? { remoteServerUpdateCheckOptions: checkOptions } : {})
    })
    try {
      // An update that claimed a server after this mark, and still owns it, outranks this refresh;
      // every other targeted listed server this refresh owns and settles before it returns.
      const begun = writes.mark()
      const listed = await window.api.runtimeEnvironments.list()
      const beforeEnvironments = get().runtimeEnvironments
      withForegroundCatalogRefresh(environmentIds, () => get().setRuntimeEnvironments(listed))
      const afterEnvironments = get().runtimeEnvironments
      const catalog =
        listed.length > 0 &&
        afterEnvironments === beforeEnvironments &&
        beforeEnvironments.length === 0
          ? listed
          : afterEnvironments
      const environments = catalog.filter(isListedRemoteServer)
      const previous = get().remoteServerUpdates
      const owned: CheckItem[] = []
      const skippedExplicitIds: string[] = []
      const initial = new Map<string, RemoteServerUpdateEntry>()
      let changed = false
      for (const environment of environments) {
        const pairing =
          catalog === afterEnvironments
            ? pairingRevisionOf(environment)
            : pairingOf(get(), environment.id)
        const existing = previous.get(environment.id)
        const recorded = writes.pairingOf(environment.id)
        const sameServer = existing !== undefined && (recorded == null || recorded === pairing)
        const targeted = environmentIds === null || environmentIds.has(environment.id)
        if (targeted && (!sameServer || !writes.operationSince(environment.id, begun))) {
          owned.push({
            environment,
            fence: { claim: writes.claim(environment.id, pairing), pairing }
          })
        } else if (targeted && checkOptions) {
          // Keep the explicit channel check pending even if the update batch finished before list() settled.
          skippedExplicitIds.push(environment.id)
        }
        if (sameServer) {
          const kept =
            existing.name === environment.name ? existing : { ...existing, name: environment.name }
          if (kept !== existing) {
            changed = true
          }
          initial.set(environment.id, kept)
        } else if (targeted) {
          changed = true
          initial.set(environment.id, checkingRemoteServerUpdateEntry(environment))
        }
      }
      if (changed || initial.size !== previous.size) {
        set({ remoteServerUpdates: initial })
      }
      let checked: CheckItem[] = []
      if (owned.length > 0) {
        checked = await runChecks(owned, {
          keepOnOffline: false,
          checkOptions,
          preserveFailureDetails,
          rethrowPrerequisiteError: true,
          onPublished: (published) => followUp(published, checkOptions)
        })
        if (checkOptions) {
          for (const { environment, fence } of owned) {
            if (writes.operationSince(environment.id, fence.claim)) {
              skippedExplicitIds.push(environment.id)
            }
          }
        }
      }
      if (owned.length > 0 || skippedExplicitIds.length === 0) {
        set({
          remoteServerUpdatesLastCheckedAt: Date.now(),
          // After a default check, the dialog must dispatch for the targets it now displays.
          ...(!checkOptions && !preserveFailureDetails && environmentIds === null
            ? { remoteServerUpdateCheckOptions: null }
            : {})
        })
      }
      const checkedPairingsByEnvironmentId: Record<string, number | null> = {}
      for (const { environment, fence } of checked) {
        checkedPairingsByEnvironmentId[environment.id] = fence.pairing
      }
      return {
        result: {
          revision,
          options: checkOptions,
          fullInventory: environmentIds === null && checked.length === environments.length,
          checkedEnvironmentIds: checked.map(({ environment }) => environment.id),
          checkedPairingsByEnvironmentId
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
          // Only servers this check observed, on the pairing they have now: an unchecked or
          // re-paired one's target and sessions are not what the user confirmed.
          remoteServerUpdateCheckCovers(
            expectedCheck,
            entry.environmentId,
            pairingOf(state, entry.environmentId)
          )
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
          next.set(entry.environmentId, { ...attemptOf(entry), phase: 'queued', error: null })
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
              attemptOf(entry),
              transportFor(environmentId, fence),
              (progress) => publish([{ environmentId, fence, entry: progress }]),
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
