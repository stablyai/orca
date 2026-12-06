import type {
  WakaTimeActivityEvent,
  WakaTimeConnectionState,
  WakaTimeCurrentActivity,
  WakaTimeHealthCheckResult,
  WakaTimeSettings,
  WakaTimeStatusSnapshot,
  WakaTimeTodaySummary
} from '../../shared/wakatime/wakatime-types'
import {
  createWakaTimeCurrentActivity,
  enforceWakaTimeBrowserPrivacy,
  resolveWakaTimeSkipStage
} from './wakatime-cli-codec'
import { runWakaTimeHeartbeatBatch } from './wakatime-cli-runner'
import {
  buildWakaTimeHealthCheckResult,
  buildWakaTimeStatusSnapshot
} from './wakatime-health-check'
import {
  WakaTimeAiSyncDebouncer,
  WakaTimeFlushTimer,
  WakaTimeHeartbeatBuffer
} from './wakatime-heartbeat-buffer'
import {
  persistPendingWakaTimeOnDispose,
  reconcileWakaTimeBatchOutcome,
  restorePendingWakaTimeIntoBuffer
} from './wakatime-pending-queue'
import { WakaTimeRuntimeEnvironment } from './wakatime-runtime-environment'
import { WakaTimeTodayTracker } from './wakatime-today-tracker'

const AI_SYNC_DEBOUNCE_MS = 15_000
const WRITE_FLUSH_DELAY_MS = 2_000

export class WakaTimeHeartbeatEngine {
  private readonly onStatusChanged: () => void
  private readonly buffer = new WakaTimeHeartbeatBuffer()
  private readonly env: WakaTimeRuntimeEnvironment
  private readonly flushTimer = new WakaTimeFlushTimer()
  private readonly aiSyncDebouncer = new WakaTimeAiSyncDebouncer()
  private readonly todayTracker = new WakaTimeTodayTracker()
  private settings: WakaTimeSettings
  private paused = false
  private connectionState: WakaTimeConnectionState = 'idle'
  private lastError: string | null = null
  private currentActivity: WakaTimeCurrentActivity | null = null
  private activeFlushPromise: Promise<void> | null = null
  private pendingRestorePromise: Promise<void> | null = null
  private pendingRestored = false
  private consecutiveLaunchFailures = 0
  private sentCountSession = 0
  private lastSentAt: number | null = null

  constructor(options: {
    appVersion: string
    settings: WakaTimeSettings
    onStatusChanged: () => void
  }) {
    this.settings = options.settings
    this.onStatusChanged = options.onStatusChanged
    this.env = new WakaTimeRuntimeEnvironment(options.appVersion, options.onStatusChanged)
  }

  public async initialize(): Promise<void> {
    this.pendingRestorePromise = restorePendingWakaTimeIntoBuffer(this.buffer)
      .catch(() => {})
      .finally(() => {
        this.pendingRestored = true
      })
    await Promise.all([this.refreshCredentials(), this.pendingRestorePromise])
    this.scheduleFlushIfPending()
    if (this.settings.enabled && (this.env.apiKey || this.env.oauthToken)) {
      void this.ensureCliReady().then(() => void this.refreshToday(false))
    }
    this.onStatusChanged()
  }

  public updateSettings(next: WakaTimeSettings): void {
    const needsRefresh =
      this.settings.apiUrl !== next.apiUrl || (!this.settings.enabled && next.enabled)
    this.settings = next
    if (!next.enabled) {
      this.flushTimer.clear()
    }
    if (!next.enabled || !next.syncAiHeartbeats) {
      this.aiSyncDebouncer.clear()
    }
    if (needsRefresh) {
      void this.refreshCredentials().then(() => {
        if (this.settings.enabled && this.env.apiKey) {
          void this.ensureCliReady()
          this.scheduleFlushIfPending()
        }
        this.onStatusChanged()
      })
      return
    }
    this.onStatusChanged()
  }

  private scheduleFlushIfPending(): void {
    if (this.settings.enabled && !this.paused && this.env.apiKey && this.buffer.queuedCount > 0) {
      this.flushTimer.schedule(this.settings.flushIntervalSeconds * 1000, () => void this.flush())
    }
  }

  public async refreshCredentials(): Promise<void> {
    await this.env.refreshCredentials(this.settings.apiUrl)
    if (this.todayTracker.syncContext(this.env)) {
      this.onStatusChanged()
    }
    if (this.env.apiKey && this.connectionState === 'invalid-key') {
      this.connectionState = 'idle'
      this.lastError = null
      this.onStatusChanged()
    }
  }

  public togglePause(): boolean {
    this.paused = !this.paused
    if (this.paused) {
      this.aiSyncDebouncer.clear()
    }
    this.onStatusChanged()
    return this.paused
  }

  public async ensureCliReady(forceDownload = false): Promise<string | null> {
    const cliPath = await this.env.ensureCliReady(forceDownload)
    if (!cliPath && this.env.lastCliError) {
      this.lastError = this.env.lastCliError
    }
    return cliPath
  }

  public recordActivity(rawEvent: WakaTimeActivityEvent): void {
    const event = enforceWakaTimeBrowserPrivacy(rawEvent, this.settings)
    const entity = event.entity.trim()
    if (!entity) {
      return
    }
    const debug = this.settings.debugLogging
    const skipStage = resolveWakaTimeSkipStage(event, entity, this.settings, this.paused)
    if (skipStage) {
      this.buffer.recordEvent(skipStage, event.source, entity, debug, event.category)
      return
    }
    const nowMs = Date.now()
    const normalized: WakaTimeActivityEvent = { ...event, entity, time: event.time ?? nowMs / 1000 }
    this.currentActivity = createWakaTimeCurrentActivity(normalized, nowMs)
    if (!this.env.apiKey) {
      this.buffer.recordEvent('skipped_no_key', event.source, entity, debug, event.category)
      this.onStatusChanged()
      return
    }
    if (!this.buffer.tryEnqueue(normalized, nowMs, this.settings.heartbeatIntervalSeconds * 1000)) {
      this.buffer.recordEvent('skipped_throttled', event.source, entity, debug, event.category)
      return
    }
    this.buffer.recordEvent('enqueued', event.source, entity, debug, event.category)
    this.flushTimer.schedule(
      event.isWrite ? WRITE_FLUSH_DELAY_MS : this.settings.flushIntervalSeconds * 1000,
      () => void this.flush()
    )
    this.onStatusChanged()
  }

  public scheduleAiHeartbeatSync(project?: string, projectFolder?: string): void {
    this.aiSyncDebouncer.schedule({
      delayMs: AI_SYNC_DEBOUNCE_MS,
      canRun: () =>
        Boolean(
          this.settings.enabled && !this.paused && this.settings.syncAiHeartbeats && this.env.apiKey
        ),
      ensureCliReady: () => this.ensureCliReady(),
      env: this.env,
      buffer: this.buffer,
      onDone: this.onStatusChanged,
      project,
      projectFolder
    })
  }

  public async flush(): Promise<void> {
    this.flushTimer.clear()
    if (this.activeFlushPromise) {
      await this.activeFlushPromise
      return
    }
    if (!this.settings.enabled || this.buffer.queuedCount === 0) {
      return
    }
    const run = this.executeFlush()
    this.activeFlushPromise = run
    try {
      await run
    } finally {
      if (this.activeFlushPromise === run) {
        this.activeFlushPromise = null
      }
    }
  }

  private async executeFlush(): Promise<void> {
    if (!this.env.apiKey) {
      await this.refreshCredentials()
    }
    if (!this.settings.enabled || !this.env.apiKey || this.buffer.queuedCount === 0) {
      return
    }
    const cliPath = await this.ensureCliReady()
    if (!cliPath || !this.settings.enabled || this.buffer.queuedCount === 0) {
      return
    }
    const batch = this.buffer.drain()
    if (batch.length === 0) {
      return
    }
    const primary = batch[0]
    const debug = this.settings.debugLogging
    this.connectionState = 'sending'
    this.buffer.recordEvent('send_started', primary.source, primary.entity, debug, primary.category)
    this.onStatusChanged()
    let retryDelayMs: number | null = null
    try {
      const outcome = await runWakaTimeHeartbeatBatch({
        cliPath,
        baseArgs: this.env.baseCliArgs(),
        batch,
        syncAiHeartbeats: this.settings.syncAiHeartbeats
      })
      this.connectionState = outcome.connectionState
      this.lastError = outcome.lastError
      const reconciled = reconcileWakaTimeBatchOutcome({
        batch,
        outcome,
        buffer: this.buffer,
        debugLogging: this.settings.debugLogging,
        flushIntervalSeconds: this.settings.flushIntervalSeconds,
        consecutiveLaunchFailures: this.consecutiveLaunchFailures
      })
      this.consecutiveLaunchFailures = reconciled.consecutiveLaunchFailures
      retryDelayMs = reconciled.retryDelayMs
      if (outcome.sentCount > 0) {
        this.sentCountSession += outcome.sentCount
        this.lastSentAt = Date.now()
        void this.refreshToday(false)
      }
    } finally {
      if (this.settings.enabled && this.buffer.queuedCount > 0) {
        this.flushTimer.schedule(
          retryDelayMs ?? this.settings.flushIntervalSeconds * 1000,
          () => void this.flush()
        )
      }
      this.onStatusChanged()
    }
  }

  public async refreshToday(force: boolean): Promise<WakaTimeTodaySummary | null> {
    return this.todayTracker.refresh({
      force,
      env: this.env,
      buffer: this.buffer,
      ensureCliReady: () => this.ensureCliReady(),
      onUpdated: () => {
        if (this.connectionState === 'idle') {
          this.connectionState = 'connected'
        }
        this.onStatusChanged()
      }
    })
  }

  public async runHealthCheck(): Promise<WakaTimeHealthCheckResult> {
    await this.refreshCredentials()
    const cliPath = await this.ensureCliReady()
    const today = cliPath || this.env.oauthToken ? await this.refreshToday(true) : null
    return buildWakaTimeHealthCheckResult({
      env: this.env,
      lastError: this.lastError,
      enabled: this.settings.enabled,
      paused: this.paused,
      today,
      buffer: this.buffer,
      sentCountSession: this.sentCountSession
    })
  }

  public getSnapshot(): WakaTimeStatusSnapshot {
    return buildWakaTimeStatusSnapshot({
      enabled: this.settings.enabled,
      paused: this.paused,
      env: this.env,
      connectionState: this.connectionState,
      lastError: this.lastError,
      today: this.todayTracker.today,
      currentActivity: this.currentActivity,
      buffer: this.buffer,
      sentCountSession: this.sentCountSession,
      lastSentAt: this.lastSentAt
    })
  }

  public async dispose(): Promise<void> {
    this.aiSyncDebouncer.clear()
    this.flushTimer.clear()
    await persistPendingWakaTimeOnDispose({
      buffer: this.buffer,
      pendingRestorePromise: this.pendingRestorePromise,
      isPendingRestored: () => this.pendingRestored,
      getActiveFlushPromise: () => this.activeFlushPromise,
      flush: () => this.flush()
    })
  }
}
