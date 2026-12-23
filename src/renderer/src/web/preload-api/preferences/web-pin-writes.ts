import type { StatusBarUsageWindowOverrides } from '../../../../../shared/status-bar/status-bar-usage-window-preference'
import {
  applyStatusBarUsageWindowOverridesPatch,
  diffStatusBarUsageWindowOverrides,
  normalizeStatusBarUsageWindowOverrides
} from '../../../../../shared/status-bar/status-bar-usage-window-preference'
import type { PairedUiState } from '../../../../../shared/remote-runtime/pairing/pairing-local-ui-fields'
import type { PersistedUIState } from '../../../../../shared/orca-profiles/persisted-ui-state-types'
import type { PreloadApi } from '../../../../../preload/api-types'
import { callRuntimeResult } from '../../runtime/client/web-runtime-calls'
import { readLocalWebUIState } from './web-ui-state'

type UIUpdates = Parameters<PreloadApi['ui']['set']>[0]

/**
 * Keeps paired-web pin writes on the active host's own pin map: after a host switch the store still
 * shows the previous host's full map until hydration refreshes it, so a whole-map `ui.set` would
 * copy unrelated pins onto the destination host. Apply only the per-provider delta to what the
 * host reports for itself, serialized so rapid consecutive edits do not read-modify-write over each other.
 */
export function createWebPinWrites(deps: {
  activeHostKey: () => string | undefined
  persistLocalUpdates: (updates: UIUpdates) => void
  sendHostUiSet: (hostKey: string | undefined, updates: UIUpdates) => Promise<unknown>
}) {
  const listeners = new Set<(ui: PersistedUIState) => void>()
  let queue: Promise<void> = Promise.resolve()
  const persistPins = (statusBarUsageWindowOverrides: StatusBarUsageWindowOverrides) =>
    deps.persistLocalUpdates({ statusBarUsageWindowOverrides })
  let lastRendered = normalizeStatusBarUsageWindowOverrides(
    readLocalWebUIState().statusBarUsageWindowOverrides
  )

  const applyToHost = async (
    previous: StatusBarUsageWindowOverrides,
    requested: StatusBarUsageWindowOverrides,
    hostKey: string | undefined
  ): Promise<void> => {
    const patch = diffStatusBarUsageWindowOverrides(previous, requested)
    if (Object.keys(patch).length === 0 || deps.activeHostKey() !== hostKey) {
      return
    }
    try {
      const result = await callRuntimeResult<{ ui?: PairedUiState }>('ui.get', undefined, 15_000)
      if (deps.activeHostKey() !== hostKey) {
        return
      }
      const hostOverrides = result.ui?.statusBarUsageWindowOverrides
      // Hosts that omit statusBarUsageWindowOverrides do not persist it; pins stay browser-local.
      if (hostOverrides === undefined) {
        return
      }
      const merged = applyStatusBarUsageWindowOverridesPatch(hostOverrides, patch)
      if (lastRendered === requested) {
        lastRendered = merged
      }
      persistPins(merged)
      const snapshot = readLocalWebUIState()
      for (const listener of listeners) {
        listener(snapshot)
      }
      await deps.sendHostUiSet(hostKey, { statusBarUsageWindowOverrides: merged })
    } catch {
      // Why: offline/unpaired web clients already persisted the optimistic local map at write entry.
    }
  }

  const writePins = (overrides: StatusBarUsageWindowOverrides): Promise<void> => {
    const hostKey = deps.activeHostKey()
    const previous = lastRendered
    const requested = normalizeStatusBarUsageWindowOverrides(overrides)
    lastRendered = requested
    persistPins(requested)
    const run = queue.then(() => applyToHost(previous, requested, hostKey))
    queue = run.catch(() => {})
    return run
  }

  return {
    observeHydrated: (overrides: StatusBarUsageWindowOverrides | undefined): void => {
      lastRendered = normalizeStatusBarUsageWindowOverrides(overrides)
    },
    set: async (
      updates: UIUpdates,
      writeNonPinUpdates: (rest: UIUpdates) => Promise<void>
    ): Promise<void> => {
      if (updates.statusBarUsageWindowOverrides !== undefined) {
        const { statusBarUsageWindowOverrides, ...rest } = updates
        await writePins(statusBarUsageWindowOverrides)
        updates = rest
      }
      if (Object.keys(updates).length > 0) {
        await writeNonPinUpdates(updates)
      }
    },
    onStateChanged: (callback: (ui: PersistedUIState) => void) => {
      listeners.add(callback)
      return () => {
        listeners.delete(callback)
      }
    }
  }
}
