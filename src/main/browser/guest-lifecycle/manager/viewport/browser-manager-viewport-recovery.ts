import type { BrowserViewportOverride } from '../../../../../shared/browser/workspaces/browser-workspace-types'
import * as cdp from '../../../cdp/debugger/guest-cdp-metrics'
import type {
  ApplyViewportOptions,
  HeldAgentViewport,
  ViewportPresetState
} from './browser-manager-viewport-scroll-state'

const deferredFailuresByOptions = new WeakMap<ApplyViewportOptions, Set<cdp.ViewportSetting>>()

export const settingRollbacks = (
  source: number | { touch?: number; mouse?: number; identity?: number } | undefined
) =>
  typeof source === 'number'
    ? { touch: source, mouse: source, identity: source }
    : { touch: source?.touch, mouse: source?.mouse, identity: source?.identity }

export function markDeferredSettingFailure(
  presets: Map<string, ViewportPresetState>,
  tab: string,
  guest: Electron.WebContents,
  setting: cdp.ViewportSetting,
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
  const existing = preset.stale?.[setting]
  if (
    existing !== undefined &&
    (existing > since ||
      (existing === since && (setting !== 'identity' || !device || preset.stale?.device)))
  ) {
    return
  }
  const next = { ...preset.stale, [setting]: since }
  if (setting === 'identity') {
    next.device = device || undefined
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
  const deferredFailures = new Set<cdp.ViewportSetting>()
  const wrapped: ApplyViewportOptions = {
    ...options,
    rollback: {
      ...options.rollback,
      onDeferredSettingFailure: (setting, since) => {
        deferredFailures.add(setting)
        markDeferredSettingFailure(presets, tab, guest, setting, since, device)
      }
    }
  }
  deferredFailuresByOptions.set(wrapped, deferredFailures)
  return wrapped
}

export function recordViewportRecoveryOutcome(
  presets: Map<string, ViewportPresetState>,
  tab: string,
  guest: Electron.WebContents,
  options: ApplyViewportOptions,
  metricsApplied: boolean,
  touchApplied: boolean,
  identityApplied: boolean,
  applied: boolean,
  mouseApplied = touchApplied
): void {
  const preset = presets.get(tab)
  if (preset?.guestWebContentsId !== guest.id) {
    return
  }
  const deferredFailures = deferredFailuresByOptions.get(options)
  const touchDone = touchApplied && !deferredFailures?.has('touch')
  const mouseDone = mouseApplied && !deferredFailures?.has('mouse')
  const identityOk = identityApplied && !deferredFailures?.has('identity')
  const allApplied = applied && !(deferredFailures && deferredFailures.size > 0)
  if (options.rollback && !guest.isDestroyed() && guest.debugger.isAttached()) {
    const next = { ...preset.stale }
    if (options.rollback.touch !== undefined) {
      if (touchDone) {
        next.touch = undefined
      } else if (next.touch === undefined || options.rollback.touch >= next.touch) {
        next.touch = options.rollback.touch
      }
    }
    if (options.rollback.mouse !== undefined) {
      if (mouseDone) {
        next.mouse = undefined
      } else if (next.mouse === undefined || options.rollback.mouse >= next.mouse) {
        next.mouse = options.rollback.mouse
      }
    }
    if (options.rollback.identity !== undefined) {
      const identityDone =
        (options.keepUserAgent || metricsApplied || options.attempt?.identity !== undefined) &&
        identityOk
      if (identityDone) {
        next.identity = undefined
        next.device = undefined
      } else if (next.identity === undefined || options.rollback.identity >= next.identity) {
        next.identity = options.rollback.identity
        next.device = Boolean(options.rollback.device) || undefined
      }
    }
    if (next.touch === undefined && next.mouse === undefined && next.identity === undefined) {
      delete preset.stale
    } else {
      preset.stale = next
    }
  }
  const restoredDetached =
    allApplied &&
    options.metrics !== 'only' &&
    (!options.rollback ||
      (options.rollback.touch !== undefined &&
        options.rollback.mouse !== undefined &&
        options.rollback.identity !== undefined))
  if (restoredDetached) {
    delete preset.detachedAt
  }
  if (allApplied && !options.metrics) {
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
        const mouse = detached ?? active.stale?.mouse
        const identity = detached ?? active.stale?.identity
        const needsSettings = touch !== undefined || mouse !== undefined || identity !== undefined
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
          rollback: { touch, mouse, identity, device, onMetricsApplied },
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
