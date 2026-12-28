import type {
  StatusBarUsageWindowOverrides,
  StatusBarUsageWindowOverridesPatch
} from '#shared/status-bar/status-bar-usage-window-preference'
import {
  applyStatusBarUsageWindowOverridesPatch,
  diffStatusBarUsageWindowOverrides,
  normalizeStatusBarUsageWindowOverrides,
  toStatusBarUsageWindowOverridesWirePatch
} from '#shared/status-bar/status-bar-usage-window-preference'
import type { PairedUiState } from '#shared/remote-runtime/pairing/pairing-local-ui-fields'
import { hasRuntimeRpcErrorCode } from '#shared/remote-runtime/rpc/runtime-rpc-error-code'
import type { PersistedUIState } from '#shared/orca-profiles/persisted-ui-state-types'
import type { PreloadApi } from '../../../../../preload/api-types'
import { callRuntimeResult } from '../../runtime/client/web-runtime-calls'
import type { HostUiUpdatePayload } from './web-new-host-ui-keys'

type UIUpdates = Parameters<PreloadApi['ui']['set']>[0]

function overridesFromSetResponse(response: unknown): StatusBarUsageWindowOverrides | undefined {
  if (!response || typeof response !== 'object' || !('ui' in response)) {
    return undefined
  }
  const ui = response.ui
  if (!ui || typeof ui !== 'object' || !('statusBarUsageWindowOverrides' in ui)) {
    return undefined
  }
  const overrides = ui.statusBarUsageWindowOverrides
  return overrides && typeof overrides === 'object'
    ? normalizeStatusBarUsageWindowOverrides(overrides)
    : undefined
}

/**
 * Keeps paired-web pin writes on the active host's own pin map: after a host switch the store still
 * shows the previous host's full map until hydration refreshes it, so a whole-map `ui.set` would
 * copy unrelated pins onto the destination host. Apply only the per-provider delta to what the
 * host reports for itself, serialized per host so rapid edits do not race or block another host.
 */
export function createWebPinWrites(deps: {
  activeHostKey: () => string | undefined
  initialOverrides: StatusBarUsageWindowOverrides | undefined
  persistLocalUpdates: (updates: UIUpdates) => PersistedUIState
  sendHostUiSet: (hostKey: string | undefined, updates: HostUiUpdatePayload) => Promise<unknown>
}) {
  const listeners = new Set<(ui: PersistedUIState) => void>()
  const queues = new Map<string | undefined, Promise<void>>()
  const unsentPatchesByHost = new Map<string | undefined, StatusBarUsageWindowOverridesPatch>()
  const wholeMapHosts = new Set<string | undefined>()
  const writeGenerationByHost = new Map<string | undefined, number>()
  const persistPins = (statusBarUsageWindowOverrides: StatusBarUsageWindowOverrides) =>
    deps.persistLocalUpdates({ statusBarUsageWindowOverrides })
  let lastRendered = normalizeStatusBarUsageWindowOverrides(deps.initialOverrides)
  let lastRenderedHostKey: string | undefined = deps.activeHostKey()
  const generationForHost = (hostKey: string | undefined): number =>
    writeGenerationByHost.get(hostKey) ?? 0
  const hasNewerOrPendingHostWrite = (
    hostKey: string | undefined,
    readStartedAtGeneration: number
  ): boolean => generationForHost(hostKey) !== readStartedAtGeneration || queues.has(hostKey)

  const applyToHost = async (
    patch: StatusBarUsageWindowOverridesPatch,
    generation: number,
    hostKey: string | undefined
  ): Promise<void> => {
    const priorUnsent = unsentPatchesByHost.get(hostKey)
    const effectivePatch: StatusBarUsageWindowOverridesPatch = priorUnsent
      ? { ...priorUnsent, ...patch }
      : patch
    if (Object.keys(effectivePatch).length === 0) {
      return
    }
    if (deps.activeHostKey() !== hostKey) {
      unsentPatchesByHost.set(hostKey, effectivePatch)
      return
    }
    try {
      const result = await callRuntimeResult<{ ui?: PairedUiState }>('ui.get', undefined, 15_000)
      if (deps.activeHostKey() !== hostKey) {
        unsentPatchesByHost.set(hostKey, effectivePatch)
        return
      }
      const hostOverrides = result.ui?.statusBarUsageWindowOverrides
      // Hosts that omit statusBarUsageWindowOverrides do not persist it; pins stay browser-local.
      if (hostOverrides === undefined) {
        unsentPatchesByHost.delete(hostKey)
        return
      }
      const merged = applyStatusBarUsageWindowOverridesPatch(hostOverrides, effectivePatch)
      const isWriteCurrent = (): boolean =>
        deps.activeHostKey() === hostKey && generationForHost(hostKey) === generation
      const writeWholeMap = async (): Promise<StatusBarUsageWindowOverrides | undefined> => {
        // ui.set targets the active connection; never send a whole-map overwrite after switching hosts.
        if (!isWriteCurrent()) {
          return undefined
        }
        const response = await deps.sendHostUiSet(hostKey, {
          statusBarUsageWindowOverrides: merged
        })
        return overridesFromSetResponse(response) ?? merged
      }
      let committed: StatusBarUsageWindowOverrides | undefined
      if (wholeMapHosts.has(hostKey)) {
        committed = await writeWholeMap()
      } else {
        try {
          // Host merges per key atomically so a second client cannot be overwritten by a stale whole map.
          const response = await deps.sendHostUiSet(hostKey, {
            statusBarUsageWindowOverridesPatch:
              toStatusBarUsageWindowOverridesWirePatch(effectivePatch)
          })
          committed = overridesFromSetResponse(response) ?? merged
        } catch (error) {
          if (!hasRuntimeRpcErrorCode(error, 'invalid_argument')) {
            throw error
          }
          // Older hosts reject the unknown patch key; fall back to whole-map writes for this host.
          wholeMapHosts.add(hostKey)
          if (!isWriteCurrent()) {
            unsentPatchesByHost.set(hostKey, effectivePatch)
            return
          }
          committed = await writeWholeMap()
        }
      }
      if (committed === undefined) {
        unsentPatchesByHost.set(hostKey, effectivePatch)
        return
      }
      unsentPatchesByHost.delete(hostKey)
      // Do not publish an older merge over newer queued selections for this host or after switching hosts.
      if (deps.activeHostKey() === hostKey && generationForHost(hostKey) === generation) {
        lastRendered = committed
        lastRenderedHostKey = hostKey
        const snapshot = persistPins(committed)
        for (const listener of listeners) {
          listener(snapshot)
        }
      }
    } catch {
      unsentPatchesByHost.set(hostKey, effectivePatch)
      // Why: offline/unpaired web clients already persisted the optimistic local map at write entry.
    }
  }

  const writePins = (overrides: StatusBarUsageWindowOverrides): Promise<void> => {
    const hostKey = deps.activeHostKey()
    const previous = lastRendered
    const requested = normalizeStatusBarUsageWindowOverrides(overrides)
    const patch = diffStatusBarUsageWindowOverrides(previous, requested)
    if (Object.keys(patch).length === 0 && !unsentPatchesByHost.has(hostKey)) {
      return queues.get(hostKey) ?? Promise.resolve()
    }
    const generation = generationForHost(hostKey) + 1
    writeGenerationByHost.set(hostKey, generation)
    lastRendered = requested
    lastRenderedHostKey = hostKey
    persistPins(requested)
    const prior = queues.get(hostKey) ?? Promise.resolve()
    const run = prior.then(() => applyToHost(patch, generation, hostKey))
    const settled = run.catch(() => {})
    queues.set(hostKey, settled)
    void settled.finally(() => {
      if (queues.get(hostKey) === settled) {
        queues.delete(hostKey)
      }
    })
    return run
  }

  return {
    readGeneration: (hostKey: string | undefined): number => generationForHost(hostKey),
    reconcileHostRead: (
      hostKey: string | undefined,
      hostUI: PairedUiState,
      readStartedAtGeneration: number
    ): PairedUiState => {
      if (
        lastRenderedHostKey === hostKey &&
        hasNewerOrPendingHostWrite(hostKey, readStartedAtGeneration)
      ) {
        return { ...hostUI, statusBarUsageWindowOverrides: lastRendered }
      }
      return hostUI
    },
    observeHydrated: (
      overrides: StatusBarUsageWindowOverrides | undefined,
      hostKey: string | undefined = deps.activeHostKey(),
      readStartedAtGeneration: number = generationForHost(hostKey)
    ): void => {
      if (
        lastRenderedHostKey === hostKey &&
        hasNewerOrPendingHostWrite(hostKey, readStartedAtGeneration)
      ) {
        return
      }
      if (!queues.has(hostKey)) {
        unsentPatchesByHost.delete(hostKey)
      }
      lastRendered = normalizeStatusBarUsageWindowOverrides(overrides)
      lastRenderedHostKey = hostKey
    },
    set: async (
      updates: UIUpdates,
      writeNonPinUpdates: (rest: UIUpdates) => Promise<void>
    ): Promise<void> => {
      if (updates.statusBarUsageWindowOverrides === undefined) {
        if (Object.keys(updates).length > 0) {
          await writeNonPinUpdates(updates)
        }
        return
      }
      const { statusBarUsageWindowOverrides, ...rest } = updates
      // Start both synchronously at entry so non-pin fields persist and bind to the original host
      // before the pin pre-write read yields.
      const pinWrite = writePins(statusBarUsageWindowOverrides)
      const nonPinWrite = Object.keys(rest).length > 0 ? writeNonPinUpdates(rest) : undefined
      await (nonPinWrite ? Promise.all([pinWrite, nonPinWrite]) : pinWrite)
    },
    onStateChanged: (callback: (ui: PersistedUIState) => void) => {
      listeners.add(callback)
      return () => {
        listeners.delete(callback)
      }
    }
  }
}
