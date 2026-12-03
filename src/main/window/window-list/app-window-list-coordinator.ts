import type { BrowserWindow } from 'electron'
import { appWindows, onAppWindowsChanged, type AppWindowEntry } from '../app-window-registry'
import {
  buildWindowListSnapshot,
  createTrackedWindowState,
  isTrackedWindowListEntry,
  resolvePrimaryFullScreenDisplayId,
  type TrackedWindowState,
  type WindowListMetadata
} from './window-list-bounds-tracker'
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
  private readonly saveDebounceMs: number
  private readonly firstPaintFallbackMs: number
  private readonly yieldAfterPaint?: () => Promise<void>
  private readonly platform: NodeJS.Platform

  private persistence: WindowListPersistence | null = null
  private startupSnapshot: PersistedWindowRecord[] = []
  private readonly trackedByWebContentsId = new Map<number, TrackedWindowState>()
  private readonly metadataByKey = new Map<string, WindowListMetadata>()
  private readonly restoredSeedByKey = new Map<string, PlannedSecondaryRestoreWindow>()
  private readonly paintedWindows = new WeakSet<BrowserWindow>()
  private readonly secondaryOpeners = new Map<SecondaryAppWindowKind, SecondaryWindowOpener>()
  private restoreFilter: WindowRestoreFilter | null = null
  private unsubscribeRegistry: (() => void) | null = null
  private restoreAbortController: AbortController | null = null
  private awaitingLaunchRestore = false
  private restoring = false
  private frozenForQuit = false

  constructor(options: AppWindowListCoordinatorOptions = {}) {
    this.saveDebounceMs = options.saveDebounceMs ?? DEFAULT_BOUNDS_DEBOUNCE_MS
    this.firstPaintFallbackMs = options.firstPaintFallbackMs ?? DEFAULT_FIRST_PAINT_FALLBACK_MS
    this.yieldAfterPaint = options.yieldAfterPaint
    this.platform = options.platform ?? process.platform
  }

  /** Bind to the profile directory and load the prior session's open windows before any window opens. */
  async initialize(profileDirectory: string): Promise<PersistedWindowRecord[]> {
    this.persistence?.close()
    const persistence = new WindowListPersistence(windowListFilePath(profileDirectory))
    this.persistence = persistence
    this.frozenForQuit = false
    this.restoring = false
    const loaded = await persistence.read()
    // Guard against dispose() or re-initialization while reading from disk.
    if (this.persistence !== persistence) {
      return []
    }
    this.startupSnapshot = loaded
    // Hold writes until launch restore runs so opening the primary window cannot overwrite saved secondaries.
    this.awaitingLaunchRestore = this.startupSnapshot.some((entry) => entry.kind !== 'main')
    if (!this.unsubscribeRegistry) {
      for (const entry of appWindows()) {
        this.trackEntry(entry)
      }
      this.unsubscribeRegistry = onAppWindowsChanged((event) => {
        if (event.type === 'registered') {
          this.trackEntry(event.entry)
        } else {
          this.untrackEntry(event.entry)
        }
      })
    }
    return [...this.startupSnapshot]
  }

  setWindowPayload(
    windowKey: string,
    payload: unknown,
    options?: { parentWindowKey?: string }
  ): void {
    const parentWindowKey =
      options && Object.hasOwn(options, 'parentWindowKey')
        ? options.parentWindowKey
        : this.metadataByKey.get(windowKey)?.parentWindowKey
    this.metadataByKey.set(windowKey, {
      payload,
      hasPayload: payload !== undefined,
      ...(parentWindowKey !== undefined ? { parentWindowKey } : {})
    })
    if (this.hasTrackedKey(windowKey)) {
      this.schedulePersist()
    }
  }

  getWindowPayload(windowKey: string): unknown {
    return this.metadataByKey.get(windowKey)?.payload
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
      platform: this.platform,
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
    const primaryFullScreenDisplayId = resolvePrimaryFullScreenDisplayId(
      primaryWindow,
      this.trackedByWebContentsId.get(primaryWindow.webContents.id)
    )
    const plan = this.getStartupPlan({ primaryFullScreenDisplayId })
    if (plan.secondaries.length === 0) {
      await this.reconcilePrunedOnlyPlan(primaryWindow, plan.prunedKeys.length > 0)
      return { restoredKeys: [], failedKeys: [], skippedKeys: [], aborted: false }
    }

    // Pause disk writes during restore so an early quit or crash never clobbers un-restored windows.
    this.awaitingLaunchRestore = false
    this.restoring = true
    const controller = new AbortController()
    this.restoreAbortController = controller
    try {
      return await restoreSecondaryWindowsSequentially({
        primaryWindow,
        secondaries: plan.secondaries,
        openSecondary: (planned) => this.openRestoredSecondary(planned),
        hasPainted: (window) => this.paintedWindows.has(window),
        signal: controller.signal,
        firstPaintFallbackMs: this.firstPaintFallbackMs,
        ...(this.yieldAfterPaint ? { yieldAfterPaint: this.yieldAfterPaint } : {})
      })
    } finally {
      if (this.restoreAbortController === controller) {
        this.restoreAbortController = null
      }
      if (!this.frozenForQuit && !controller.signal.aborted) {
        this.restoring = false
        await this.persistence?.writeNow(this.snapshot())
      }
    }
  }

  /** Capture open full windows before quit closes them, then freeze further teardown mutations. */
  freezeAndFlushForQuit(): void {
    this.frozenForQuit = true
    this.restoreAbortController?.abort()
    this.restoreAbortController = null
    for (const tracked of this.trackedByWebContentsId.values()) {
      tracked.clearBoundsTimer()
    }
    this.persistence?.cancelScheduledWrite()
    // If quit interrupted before secondary restore finished, keep the prior on-disk list intact.
    if (this.restoring || this.awaitingLaunchRestore) {
      return
    }
    for (const tracked of this.trackedByWebContentsId.values()) {
      tracked.refreshLiveBounds()
    }
    this.persistence?.writeNowSync(this.snapshot())
  }

  resumeAfterQuitAborted(): void {
    this.frozenForQuit = false
    if (!this.restoring && !this.awaitingLaunchRestore) {
      this.schedulePersist()
    }
  }

  snapshot(): PersistedWindowRecord[] {
    return buildWindowListSnapshot(this.trackedByWebContentsId.values(), this.metadataByKey)
  }

  dispose(): void {
    this.restoreAbortController?.abort()
    this.restoreAbortController = null
    this.unsubscribeRegistry?.()
    this.unsubscribeRegistry = null
    for (const tracked of this.trackedByWebContentsId.values()) {
      tracked.clearBoundsTimer()
      tracked.disposeListeners()
    }
    this.trackedByWebContentsId.clear()
    this.metadataByKey.clear()
    this.restoredSeedByKey.clear()
    this.secondaryOpeners.clear()
    this.restoreFilter = null
    this.persistence?.close()
    this.persistence = null
    this.awaitingLaunchRestore = this.restoring = this.frozenForQuit = false
  }

  private async reconcilePrunedOnlyPlan(
    primaryWindow: BrowserWindow,
    hadPrunedEntries: boolean
  ): Promise<void> {
    if (!hadPrunedEntries || this.frozenForQuit) {
      this.awaitingLaunchRestore = false
      return
    }
    const controller = new AbortController()
    this.restoreAbortController = controller
    try {
      await waitForWindowFirstPaint(primaryWindow, {
        alreadyPainted: this.paintedWindows.has(primaryWindow),
        fallbackMs: this.firstPaintFallbackMs,
        signal: controller.signal
      })
      if (!this.frozenForQuit && !controller.signal.aborted) {
        this.awaitingLaunchRestore = false
        await this.persistence?.writeNow(this.snapshot())
      }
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
    if (Object.hasOwn(planned, 'payload') || planned.parentWindowKey !== undefined) {
      this.metadataByKey.set(planned.windowKey, {
        payload: planned.payload,
        hasPayload: planned.payload !== undefined,
        ...(planned.parentWindowKey !== undefined
          ? { parentWindowKey: planned.parentWindowKey }
          : {})
      })
    }
    try {
      return await opener(planned)
    } finally {
      this.restoredSeedByKey.delete(planned.windowKey)
    }
  }

  private hasTrackedKey(windowKey: string): boolean {
    return [...this.trackedByWebContentsId.values()].some((t) => t.entry.windowKey === windowKey)
  }

  private schedulePersist(): void {
    if (!this.persistence || this.restoring || this.awaitingLaunchRestore || this.frozenForQuit) {
      return
    }
    this.persistence.scheduleWrite(() => this.snapshot(), this.saveDebounceMs)
  }

  private trackEntry(entry: AppWindowEntry): void {
    if (!isTrackedWindowListEntry(entry) || this.trackedByWebContentsId.has(entry.webContentsId)) {
      return
    }
    const tracked = createTrackedWindowState({
      entry,
      seed: this.restoredSeedByKey.get(entry.windowKey),
      saveDebounceMs: this.saveDebounceMs,
      isFrozen: () => this.frozenForQuit,
      onPainted: (win) => this.paintedWindows.add(win),
      onChanged: () => this.schedulePersist()
    })
    this.trackedByWebContentsId.set(entry.webContentsId, tracked)
    this.schedulePersist()
  }

  private untrackEntry(entry: AppWindowEntry): void {
    const tracked = this.trackedByWebContentsId.get(entry.webContentsId)
    if (!tracked) {
      return
    }
    tracked.clearBoundsTimer()
    tracked.disposeListeners()
    this.trackedByWebContentsId.delete(entry.webContentsId)
    if (!this.hasTrackedKey(entry.windowKey)) {
      this.metadataByKey.delete(entry.windowKey)
    }
    if (!this.frozenForQuit) {
      this.schedulePersist()
    }
  }
}

export const appWindowList = new AppWindowListCoordinator()
