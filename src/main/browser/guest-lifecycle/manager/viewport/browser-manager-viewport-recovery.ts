import type { BrowserViewportOverride } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import * as cdp from '../../../cdp/debugger/guest-cdp-metrics'
import type {
  ApplyViewportOptions,
  HeldAgentViewport,
  ViewportPresetState
} from './browser-manager-viewport-scroll-state'

export function markDeferredSettingFailure(
  presets: Map<string, ViewportPresetState>,
  tab: string,
  guest: Electron.WebContents,
  setting: 'touch' | 'identity',
  since: number,
  device?: boolean
): void {
  const preset = presets.get(tab)
  if (
    preset?.guestWebContentsId !== guest.id ||
    guest.isDestroyed() ||
    !guest.debugger.isAttached()
  ) {
    return
  }
  const next = { ...preset.stale, [setting]: since }
  if (setting === 'identity' && device) {
    next.device = true
  }
  preset.stale = next
}

export function withDeferredSettingFailure(
  presets: Map<string, ViewportPresetState>,
  tab: string,
  guest: Electron.WebContents,
  options: ApplyViewportOptions
): ApplyViewportOptions {
  if (!options.rollback) {
    return options
  }
  const device = Boolean(options.rollback.device)
  return {
    ...options,
    rollback: {
      ...options.rollback,
      onDeferredSettingFailure: (setting, since) =>
        markDeferredSettingFailure(presets, tab, guest, setting, since, device)
    }
  }
}

export function recordViewportRecoveryOutcome(
  presets: Map<string, ViewportPresetState>,
  tab: string,
  guest: Electron.WebContents,
  options: ApplyViewportOptions,
  metricsApplied: boolean,
  touchApplied: boolean,
  identityApplied: boolean,
  applied: boolean
): void {
  const preset = presets.get(tab)
  if (preset?.guestWebContentsId !== guest.id) {
    return
  }
  if (options.rollback && !guest.isDestroyed() && guest.debugger.isAttached()) {
    const next = { ...preset.stale }
    if (options.rollback.touch !== undefined) {
      next.touch = touchApplied ? undefined : options.rollback.touch
    }
    if (options.rollback.identity !== undefined) {
      const identityDone =
        (options.keepUserAgent || metricsApplied || options.attempt?.identity !== undefined) &&
        identityApplied
      next.identity = identityDone ? undefined : options.rollback.identity
      next.device = identityDone ? undefined : Boolean(options.rollback.device) || undefined
    }
    if (next.touch === undefined && next.identity === undefined) {
      delete preset.stale
    } else {
      preset.stale = next
    }
  }
  const restoredDetached =
    applied &&
    options.metrics !== 'only' &&
    (!options.rollback ||
      (options.rollback.touch !== undefined && options.rollback.identity !== undefined))
  if (restoredDetached) {
    delete preset.detachedAt
  }
  if (applied && !options.metrics) {
    delete preset.stale
  }
}

export function restoreViewerViewportOnRelease(deps: {
  tab: string
  guest: Electron.WebContents
  gen: { epoch?: number } | undefined
  restorePreset: boolean | undefined
  viewerSize: WeakMap<Electron.WebContents, { epoch?: number }>
  presets: Map<string, ViewportPresetState>
  transientTabs: Set<string>
  heldByTab: Map<string, HeldAgentViewport>
  clearScrollState: () => void
  presetForRestore: () => ViewportPresetState | undefined
  enqueueOp: (task: () => Promise<boolean>) => Promise<boolean>
  apply: (
    requested: BrowserViewportOverride | null,
    options: ApplyViewportOptions
  ) => Promise<boolean>
}): Promise<boolean> {
  const { tab, guest, gen, restorePreset } = deps
  // Releases share the first cutoff until a detach clears the metrics.
  const epoch = ((gen ?? {}).epoch ??= cdp.readGuestDeviceMetricsEpoch(guest))
  let latest = epoch
  const onMetricsApplied = (value: number): void => {
    latest = value
  }
  const enqueue = (ready: () => boolean): Promise<boolean> =>
    deps.enqueueOp(async () => {
      const current = (): boolean => deps.viewerSize.get(guest) === gen
      const preset = current() && deps.presetForRestore()
      const hasStale = Boolean(preset && preset.stale)
      const owed = preset && (restorePreset || preset.deferred || hasStale)
      const metricsReady = owed ? ready() : false
      if (
        !owed ||
        (!metricsReady && !hasStale) ||
        (latest !== epoch && preset.detachedAt === undefined && !hasStale)
      ) {
        return true
      }
      deps.clearScrollState()
      // A debugger detach or failed rollback restores touch and identity along with metrics.
      const restore = (canRestoreMetrics: boolean): Promise<boolean> => {
        const live = deps.presets.get(tab)
        const active = live?.guestWebContentsId === guest.id ? live : preset
        const transient = deps.transientTabs.has(tab)
        const held = deps.heldByTab.get(tab)
        const detached = active.detachedAt
        const touch = detached ?? active.stale?.touch
        const identity = detached ?? active.stale?.identity
        const needsSettings = touch !== undefined || identity !== undefined
        const restoreMetrics = Boolean(restorePreset || active.deferred)
        const device = detached === undefined && active.stale?.device ? 'deferred' : undefined
        return deps.apply(active.requested, {
          keepUserAgent: detached === undefined ? !device && held?.keepUserAgent : transient,
          identityPreset: transient ? active.applied : undefined,
          metrics: !needsSettings
            ? 'only'
            : restoreMetrics && canRestoreMetrics && latest === epoch
              ? undefined
              : 'preserve',
          attempt: { onMetricsApplied },
          rollback: { touch, identity, device, onMetricsApplied },
          restoreEpoch: epoch
        })
      }
      if (await restore(metricsReady)) {
        return true
      }
      if (!current()) {
        return true
      }
      const retryMetricsReady = metricsReady ? ready() : false
      const live = deps.presets.get(tab)
      const retryStale = live?.guestWebContentsId === guest.id && Boolean(live.stale)
      return (!retryMetricsReady && !retryStale) || restore(retryMetricsReady)
    })
  return cdp.restoreViewerMetrics(guest, () => latest, enqueue)
}
