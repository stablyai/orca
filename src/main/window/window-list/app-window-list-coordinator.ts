import type { BrowserWindow } from 'electron'
import { appWindows, onAppWindowsChanged, type AppWindowEntry } from '../app-window-registry'
import type { WindowRect } from '../presentation/window-bounds-validation'
import * as boundsTracker from './window-list-bounds-tracker'
import type { TrackedWindowState } from './window-list-bounds-tracker'
import { WindowListMetadataStore, type WindowListUIStore } from './window-list-metadata'
import { WindowListPersistence, windowListFilePath } from './window-list-persistence'
import { planWindowRestore } from './window-list-restore-plan'
import {
  createWindowListRestoreRunner,
  type RestoreSecondaryWindowsOptions,
  type WindowListRestoreController
} from './window-list-restore-runner'
import {
  DEFAULT_FIRST_PAINT_FALLBACK_MS,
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

type AppWindowListCoordinatorOptions = {
  saveDebounceMs?: number
  firstPaintFallbackMs?: number
  yieldAfterPaint?: () => Promise<void>
  platform?: NodeJS.Platform
}

export class AppWindowListCoordinator {
  private persistence: WindowListPersistence | null = null
  private startupSnapshot: PersistedWindowRecord[] = []
  private lastClosedMain: PersistedWindowRecord | null = null
  private startupLoadPromise: Promise<PersistedWindowRecord[]> = Promise.resolve([])
  private readonly trackedByWebContentsId = new Map<number, TrackedWindowState>()
  private readonly metadata = new WindowListMetadataStore((windowKey) => {
    if (boundsTracker.hasTrackedWindowKey(this.trackedByWebContentsId.values(), windowKey)) {
      this.schedulePersist()
    }
  })
  readonly ui: WindowListUIStore = this.metadata
  private readonly restoredSeedByKey = new Map<string, PlannedSecondaryRestoreWindow>()
  private readonly paintedWindows = new WeakSet<BrowserWindow>()
  private readonly secondaryOpeners = new Map<SecondaryAppWindowKind, SecondaryWindowOpener>()
  private restoreFilter: WindowRestoreFilter | null = null
  private unsubscribeRegistry: (() => void) | null = null
  private readonly restoreRunner: WindowListRestoreController
  private awaitingLaunchRestore = false
  private restoring = false
  private frozenForQuit = false

  constructor(private readonly options: AppWindowListCoordinatorOptions = {}) {
    this.restoreRunner = createWindowListRestoreRunner({
      awaitStartupLoad: () => this.startupLoadPromise,
      isFrozenForQuit: () => this.frozenForQuit || !this.persistence,
      isRestoring: () => this.restoring,
      setRestoreFlags: (flags) => {
        if (flags.awaitingLaunchRestore !== undefined) {
          this.awaitingLaunchRestore = flags.awaitingLaunchRestore
        }
        if (flags.restoring !== undefined) {
          this.restoring = flags.restoring
        }
      },
      getStartupPlanForPrimary: (primaryWindow) =>
        this.getStartupPlan({
          primaryFullScreenDisplayId: boundsTracker.resolvePrimaryFullScreenDisplayId(
            primaryWindow,
            this.trackedByWebContentsId.get(primaryWindow.webContents.id)
          )
        }),
      hasPainted: (window) => this.paintedWindows.has(window),
      firstPaintFallbackMs: this.firstPaintFallbackMs,
      yieldAfterPaint: this.options.yieldAfterPaint,
      openRestoredSecondary: (planned) => this.openRestoredSecondary(planned),
      writeSnapshotNow: async () => {
        await this.persistence?.writeNow(this.snapshot())
      }
    })
  }

  private get saveDebounceMs(): number {
    return this.options.saveDebounceMs ?? DEFAULT_BOUNDS_DEBOUNCE_MS
  }

  private get firstPaintFallbackMs(): number {
    return this.options.firstPaintFallbackMs ?? DEFAULT_FIRST_PAINT_FALLBACK_MS
  }

  /** Subscribe synchronously and start the async disk read off the primary window's critical path. */
  initialize(profileDirectory: string): Promise<PersistedWindowRecord[]> {
    this.persistence?.close()
    const persistence = new WindowListPersistence(windowListFilePath(profileDirectory))
    this.persistence = persistence
    this.startupSnapshot = []
    this.lastClosedMain = null
    this.restoreRunner.reset()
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

  /** The bounds to restore a window to; for a maximized window they are on the display it fills. */
  readNormalBounds(window: BrowserWindow): WindowRect | null {
    const tracked = this.trackedByWebContentsId.get(window.webContents.id)
    tracked?.refreshLiveBounds()
    return tracked?.bounds ?? null
  }

  setWindowPayload(
    windowKey: string,
    payload: unknown,
    options?: { parentWindowKey?: string; kind?: SecondaryAppWindowKind }
  ): void {
    this.metadata.setPayload(windowKey, payload, options)
    if (boundsTracker.hasTrackedWindowKey(this.trackedByWebContentsId.values(), windowKey)) {
      this.schedulePersist()
    }
  }

  getWindowPayload(windowKey: string): unknown {
    return this.metadata.getPayload(windowKey)
  }

  /** Serve never initializes the list, so nothing untracks closed windows; drop their metadata here. */
  forgetUntrackedWindow(windowKey: string): void {
    if (!boundsTracker.hasTrackedWindowKey(this.trackedByWebContentsId.values(), windowKey)) {
      this.metadata.delete(windowKey)
    }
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

  pendingLaunchRecords(): readonly PersistedWindowRecord[] {
    return this.startupSnapshot.filter((record) => record.kind !== 'main')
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
    primaryWindow: BrowserWindow,
    options?: RestoreSecondaryWindowsOptions
  ): Promise<SequencedWindowRestoreResult> {
    return await this.restoreRunner.run({
      primaryWindow,
      remainingSecondaries: null,
      hasPrunedKeys: false,
      prepareRestore: options?.prepareRestore,
      onComplete: options?.onComplete
    })
  }

  /** Capture open full windows before quit/update/session-end closes them; idempotent while frozen. */
  freezeAndFlushForQuit(): void {
    if (this.frozenForQuit) {
      return
    }
    this.frozenForQuit = true
    this.restoreRunner.abort()
    for (const tracked of this.trackedByWebContentsId.values()) {
      tracked.clearBoundsTimer()
    }
    this.persistence?.cancelScheduledWrite()
    // Intentional trade-off: if quit interrupts a pending/active restore, preserve the prior on-disk list so un-restored windows are never lost (even if a restored one was already closed).
    if (this.restoring || this.awaitingLaunchRestore) {
      return
    }
    for (const tracked of this.trackedByWebContentsId.values()) {
      tracked.refreshLiveBounds()
    }
    this.persistence?.writeNowSync(this.snapshot())
  }

  resumeAfterQuitAborted(): void {
    if (!this.frozenForQuit) {
      return
    }
    this.frozenForQuit = false
    if (this.restoreRunner.hasInterrupted()) {
      this.restoreRunner.resumeInterrupted()
      return
    }
    if (!this.restoring && !this.awaitingLaunchRestore) {
      this.schedulePersist()
    }
  }

  snapshot(): PersistedWindowRecord[] {
    return boundsTracker.buildWindowListSnapshot(
      this.trackedByWebContentsId.values(),
      this.metadata.asReadonlyMap(),
      this.lastClosedMain
    )
  }

  dispose(): void {
    this.restoreRunner.reset()
    this.unsubscribeRegistry?.()
    this.unsubscribeRegistry = null
    boundsTracker.disposeTrackedWindowMap(this.trackedByWebContentsId)
    this.metadata.clearAll()
    this.restoredSeedByKey.clear()
    this.secondaryOpeners.clear()
    this.restoreFilter = null
    this.persistence?.close()
    this.persistence = null
    this.startupSnapshot = []
    this.lastClosedMain = null
    this.startupLoadPromise = Promise.resolve([])
    this.awaitingLaunchRestore = this.restoring = this.frozenForQuit = false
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

  private schedulePersist(): void {
    if (!this.persistence || this.restoring || this.awaitingLaunchRestore || this.frozenForQuit) {
      return
    }
    this.persistence.scheduleWrite(() => this.snapshot(), this.saveDebounceMs)
  }

  private trackEntry(entry: AppWindowEntry): void {
    if (
      !boundsTracker.isTrackedWindowListEntry(entry) ||
      this.trackedByWebContentsId.has(entry.webContentsId)
    ) {
      return
    }
    const tracked = boundsTracker.createTrackedWindowState({
      entry,
      seed: this.restoredSeedByKey.get(entry.windowKey),
      saveDebounceMs: this.saveDebounceMs,
      isFrozen: () => this.frozenForQuit,
      onPainted: (win) => this.paintedWindows.add(win),
      onChanged: () => this.schedulePersist()
    })
    if (entry.kind === 'main') {
      this.lastClosedMain = null
    } else {
      this.startupSnapshot = this.startupSnapshot.filter(
        (record) => record.windowKey !== entry.windowKey
      )
    }
    this.trackedByWebContentsId.set(entry.webContentsId, tracked)
    this.schedulePersist()
  }

  private untrackEntry(entry: AppWindowEntry): void {
    const tracked = this.trackedByWebContentsId.get(entry.webContentsId)
    if (!tracked) {
      return
    }
    if (entry.kind === 'main') {
      this.lastClosedMain = boundsTracker.buildClosedMainWindowRecord(tracked)
    }
    tracked.clearBoundsTimer()
    tracked.disposeListeners()
    this.trackedByWebContentsId.delete(entry.webContentsId)
    if (!boundsTracker.hasTrackedWindowKey(this.trackedByWebContentsId.values(), entry.windowKey)) {
      this.metadata.delete(entry.windowKey)
    }
    if (!this.frozenForQuit) {
      this.schedulePersist()
    }
  }
}

export const appWindowList = new AppWindowListCoordinator()
