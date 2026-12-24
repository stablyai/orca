import type {
  StatusBarUsageWindowOverrides,
  StatusBarUsageWindowOverridesPatch
} from '../../../../../shared/status-bar/status-bar-usage-window-preference'
import {
  applyStatusBarUsageWindowOverridesPatch,
  diffStatusBarUsageWindowOverrides,
  normalizeStatusBarUsageWindowOverrides
} from '../../../../../shared/status-bar/status-bar-usage-window-preference'
import type { PairedUiState } from '../../../../../shared/remote-runtime/pairing/pairing-local-ui-fields'
import type { PersistedUIState } from '../../../../../shared/orca-profiles/persisted-ui-state-types'
import type { PreloadApi } from '../../../../../preload/api-types'
import { callRuntimeResult } from '../../runtime/client/web-runtime-calls'

type UIUpdates = Parameters<PreloadApi['ui']['set']>[0]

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
  sendHostUiSet: (hostKey: string | undefined, updates: UIUpdates) => Promise<unknown>
}) {
  const listeners = new Set<(ui: PersistedUIState) => void>()
  const queues = new Map<string | undefined, Promise<void>>()
  const unsentPatchesByHost = new Map<string | undefined, StatusBarUsageWindowOverridesPatch>()
  const persistPins = (statusBarUsageWindowOverrides: StatusBarUsageWindowOverrides) =>
    deps.persistLocalUpdates({ statusBarUsageWindowOverrides })
  let lastRendered = normalizeStatusBarUsageWindowOverrides(deps.initialOverrides)
  // Incremented only on user writes (not hydration) so a concurrent ui.get() cannot block a
  // pending write from publishing its committed merge while still suppressing stale older writes.
  let writeGeneration = 0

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
      await deps.sendHostUiSet(hostKey, { statusBarUsageWindowOverrides: merged })
      unsentPatchesByHost.delete(hostKey)
      // Do not publish an older merge over newer queued selections or after switching hosts.
      if (deps.activeHostKey() === hostKey && writeGeneration === generation) {
        lastRendered = merged
        const snapshot = persistPins(merged)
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
    const generation = ++writeGeneration
    lastRendered = requested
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
    observeHydrated: (
      overrides: StatusBarUsageWindowOverrides | undefined,
      hostKey: string | undefined = deps.activeHostKey()
    ): void => {
      if (!queues.has(hostKey)) {
        unsentPatchesByHost.delete(hostKey)
      }
      lastRendered = normalizeStatusBarUsageWindowOverrides(overrides)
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
