import type { BrowserWindow } from 'electron'
import type { WindowChromeUIState } from '../../../shared/ui-chrome/window-chrome-ui-state'
import { appWindows, onAppWindowsChanged, type AppWindowEntry } from '../app-window-registry'
import * as boundsTracker from './window-list-bounds-tracker'
import type { TrackedWindowState } from './window-list-bounds-tracker'
import {
  clearTrackedBoundsTimers,
  refreshTrackedLiveBounds,
  trackWindowState,
  untrackWindowState,
  WindowListMetadataStore
} from './window-list-metadata'
import { WindowListPersistence, windowListFilePath } from './window-list-persistence'
import { planWindowRestore } from './window-list-restore-plan'
import {
  DEFAULT_FIRST_PAINT_FALLBACK_MS,
  restoreSecondaryWindowsSequentially,
  waitForWindowFirstPaint,
  type SecondaryWindowOpener,
  type SequencedWindowRestoreResult
} from './window-list-sequenced-restore'
import type {
  PersistedWindowRecord,
  PlannedSecondaryRestoreWindow,
  SecondaryAppWindowKind,
  WindowRestoreFilter,
  WindowRestorePlan
} from './window-list-types'

const DEFAULT_BOUNDS_DEBOUNCE_MS = 500

export type AppWindowListCoordinatorOptions = {
  saveDebounceMs?: number
  firstPaintFallbackMs?: number
  yieldAfterPaint?: () => Promise<void>
  platform?: NodeJS.Platform
}

export class AppWindowListCoordinator {
  private persistence: WindowListPersistence | null = null
  private startupSnapshot: PersistedWindowRecord[] = []
  private startupLoadPromise: Promise<PersistedWindowRecord[]> = Promise.resolve([])
  private readonly trackedByWebContentsId = new Map<number, TrackedWindowState>()
  private readonly metadata = new WindowListMetadataStore()
  private readonly restoredSeedByKey = new Map<string, PlannedSecondaryRestoreWindow>()
  private readonly paintedWindows = new WeakSet<BrowserWindow>()
  private readonly secondaryOpeners = new Map<SecondaryAppWindowKind, SecondaryWindowOpener>()
  private restoreFilter: WindowRestoreFilter | null = null
  private unsubscribeRegistry: (() => void) | null = null
  private restoreAbortController: AbortController | null = null
  private awaitingLaunchRestore = false
  private restoring = false
  private frozenForQuit = false

  constructor(private readonly options: AppWindowListCoordinatorOptions = {}) {}

  private saveDebounceMs = (): number => this.options.saveDebounceMs ?? DEFAULT_BOUNDS_DEBOUNCE_MS
  private firstPaintFallbackMs = (): number =>
    this.options.firstPaintFallbackMs ?? DEFAULT_FIRST_PAINT_FALLBACK_MS

  /** Subscribe synchronously and start the async disk read off the primary window's critical path. */
  initialize(profileDirectory: string): Promise<PersistedWindowRecord[]> {
    this.persistence?.close()
    const persistence = new WindowListPersistence(windowListFilePath(profileDirectory))
    this.persistence = persistence
    this.startupSnapshot = []
    this.frozenForQuit = false
    this.restoring = false
    // Hold writes while the async read and launch restore are pending so primary open cannot overwrite saved secondaries.
    this.awaitingLaunchRestore = true
    if (!this.unsubscribeRegistry) {
      for (const entry of appWindows()) {
        this.trackEntry(entry)
      }
      this.unsubscribeRegistry = onAppWindowsChanged((event) =>
        event.type === 'registered' ? this.trackEntry(event.entry) : this.untrackEntry(event.entry)
      )
    }
    this.startupLoadPromise = persistence
      .read()
      .then((loaded) => {
        if (this.persistence !== persistence) {
          return []
        }
        this.startupSnapshot = loaded
        if (!loaded.some((entry) => entry.kind !== 'main')) {
          this.awaitingLaunchRestore = false
        }
        return [...loaded]
      })
      .catch(() => {
        if (this.persistence === persistence) {
          this.awaitingLaunchRestore = false
        }
        return []
      })
    return this.startupLoadPromise
  }

  setWindowPayload(
    windowKey: string,
    payload: unknown,
    options?: { parentWindowKey?: string }
  ): void {
    this.metadata.setPayload(windowKey, payload, options)
    this.persistIfTracked(windowKey)
  }

  getWindowPayload = (windowKey: string): unknown => this.metadata.getPayload(windowKey)
  getWindowUI = (windowKey: string): WindowChromeUIState | undefined =>
    this.metadata.getUI(windowKey)
  seedWindowUI = (windowKey: string, initialUI: WindowChromeUIState): WindowChromeUIState =>
    this.metadata.seedUI(windowKey, initialUI)

  updateWindowUI(windowKey: string, patch: WindowChromeUIState): WindowChromeUIState | undefined {
    const { ui, changed } = this.metadata.updateUI(windowKey, patch)
    if (changed) {
      this.persistIfTracked(windowKey)
    }
    return ui
  }

  registerRestoreFilter(filter: WindowRestoreFilter): () => void {
    this.restoreFilter = filter
    return () => {
      if (this.restoreFilter === filter) {
        this.restoreFilter = null
      }
    }
  }

  registerSecondaryWindowOpener(
    kind: SecondaryAppWindowKind,
    opener: SecondaryWindowOpener
  ): () => void {
    this.secondaryOpeners.set(kind, opener)
    return () => {
      if (this.secondaryOpeners.get(kind) === opener) {
        this.secondaryOpeners.delete(kind)
      }
    }
  }

  getStartupPlan(options?: { primaryFullScreenDisplayId?: number | null }): WindowRestorePlan {
    return planWindowRestore(this.startupSnapshot, {
      filter: this.restoreFilter ?? undefined,
      supportedSecondaryKinds: new Set(this.secondaryOpeners.keys()),
      platform: this.options.platform ?? process.platform,
      primaryFullScreenDisplayId: options?.primaryFullScreenDisplayId ?? null
    })
  }

  /**
   * Restore saved secondary windows after the primary window's first paint, one at a time,
   * parents before children, then persist the reconciled list (pruning unrestorable entries).
   */
  async restoreSecondaryWindowsAfterPrimary(
    primaryWindow: BrowserWindow
  ): Promise<SequencedWindowRestoreResult> {
    await this.startupLoadPromise
    if (this.frozenForQuit) {
      return { restoredKeys: [], failedKeys: [], skippedKeys: [], aborted: true }
    }
    const primaryFullScreenDisplayId = boundsTracker.resolvePrimaryFullScreenDisplayId(
      primaryWindow,
      this.trackedByWebContentsId.get(primaryWindow.webContents.id)
    )
    const plan = this.getStartupPlan({ primaryFullScreenDisplayId })
    if (plan.secondaries.length === 0) {
      await this.settleEmptySecondaryRestore(primaryWindow, plan.prunedKeys.length > 0)
      return { restoredKeys: [], failedKeys: [], skippedKeys: [], aborted: false }
    }

    // Pause disk writes during restore so an early quit or crash never clobbers un-restored windows.
    this.awaitingLaunchRestore = false
    this.restoring = true
    return await this.withRestoreController(async (signal) => {
      try {
        return await restoreSecondaryWindowsSequentially({
          primaryWindow,
          secondaries: plan.secondaries,
          openSecondary: (planned) => this.openRestoredSecondary(planned),
          hasPainted: (window) => this.paintedWindows.has(window),
          signal,
          firstPaintFallbackMs: this.firstPaintFallbackMs(),
          ...(this.options.yieldAfterPaint ? { yieldAfterPaint: this.options.yieldAfterPaint } : {})
        })
      } finally {
        if (!this.frozenForQuit && !signal.aborted) {
          this.restoring = false
          await this.persistence?.writeNow(this.snapshot())
        }
      }
    })
  }

  /** Capture open full windows before quit/update/session-end closes them; idempotent while frozen. */
  freezeAndFlushForQuit(): void {
    if (this.frozenForQuit) {
      return
    }
    this.frozenForQuit = true
    this.restoreAbortController?.abort()
    this.restoreAbortController = null
    clearTrackedBoundsTimers(this.trackedByWebContentsId.values())
    this.persistence?.cancelScheduledWrite()
    // Intentional trade-off: if quit interrupts a pending/active restore, preserve the prior on-disk list so un-restored windows are never lost (even if a restored one was already closed).
    if (this.restoring || this.awaitingLaunchRestore) {
      return
    }
    refreshTrackedLiveBounds(this.trackedByWebContentsId.values())
    this.persistence?.writeNowSync(this.snapshot())
  }

  resumeAfterQuitAborted(): void {
    if (!this.frozenForQuit) {
      return
    }
    this.frozenForQuit = false
    if (!this.restoring && !this.awaitingLaunchRestore) {
      this.schedulePersist()
    }
  }

  snapshot = (): PersistedWindowRecord[] =>
    boundsTracker.buildWindowListSnapshot(
      this.trackedByWebContentsId.values(),
      this.metadata.asReadonlyMap()
    )

  dispose(): void {
    this.restoreAbortController?.abort()
    this.restoreAbortController = null
    this.unsubscribeRegistry?.()
    this.unsubscribeRegistry = null
    boundsTracker.disposeTrackedWindowMap(this.trackedByWebContentsId)
    this.metadata.clear()
    this.restoredSeedByKey.clear()
    this.secondaryOpeners.clear()
    this.restoreFilter = null
    this.persistence?.close()
    this.persistence = null
    this.startupSnapshot = []
    this.startupLoadPromise = Promise.resolve([])
    this.awaitingLaunchRestore = this.restoring = this.frozenForQuit = false
  }

  private async settleEmptySecondaryRestore(
    primaryWindow: BrowserWindow,
    hasPrunedKeys: boolean
  ): Promise<void> {
    if (!hasPrunedKeys || this.frozenForQuit) {
      this.awaitingLaunchRestore = false
      return
    }
    await this.withRestoreController(async (signal) => {
      await waitForWindowFirstPaint(primaryWindow, {
        alreadyPainted: this.paintedWindows.has(primaryWindow),
        fallbackMs: this.firstPaintFallbackMs(),
        signal
      })
      if (!this.frozenForQuit && !signal.aborted) {
        this.awaitingLaunchRestore = false
        await this.persistence?.writeNow(this.snapshot())
      }
    })
  }

  private async withRestoreController<T>(run: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const controller = new AbortController()
    this.restoreAbortController = controller
    try {
      return await run(controller.signal)
    } finally {
      if (this.restoreAbortController === controller) {
        this.restoreAbortController = null
      }
    }
  }

  private async openRestoredSecondary(
    planned: PlannedSecondaryRestoreWindow
  ): Promise<BrowserWindow | null> {
    const opener = this.secondaryOpeners.get(planned.kind)
    if (!opener) {
      return null
    }
    this.restoredSeedByKey.set(planned.windowKey, planned)
    this.metadata.applyRestoredSecondary(planned)
    try {
      return await opener(planned)
    } finally {
      this.restoredSeedByKey.delete(planned.windowKey)
    }
  }

  private persistIfTracked(windowKey: string): void {
    if (boundsTracker.hasTrackedWindowKey(this.trackedByWebContentsId.values(), windowKey)) {
      this.schedulePersist()
    }
  }

  private schedulePersist = (): void => {
    if (!this.persistence || this.restoring || this.awaitingLaunchRestore || this.frozenForQuit) {
      return
    }
    this.persistence.scheduleWrite(this.snapshot, this.saveDebounceMs())
  }

  private trackEntry(entry: AppWindowEntry): void {
    if (
      trackWindowState(this.trackedByWebContentsId, {
        entry,
        seed: this.restoredSeedByKey.get(entry.windowKey),
        saveDebounceMs: this.saveDebounceMs(),
        isFrozen: () => this.frozenForQuit,
        onPainted: (win) => this.paintedWindows.add(win),
        onChanged: () => this.schedulePersist()
      })
    ) {
      this.schedulePersist()
    }
  }

  private untrackEntry(entry: AppWindowEntry): void {
    if (
      untrackWindowState(this.trackedByWebContentsId, this.metadata, entry) &&
      !this.frozenForQuit
    ) {
      this.schedulePersist()
    }
  }
}

export const appWindowList = new AppWindowListCoordinator()
