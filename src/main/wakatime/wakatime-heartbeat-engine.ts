import type {
  WakaTimeActivityEvent,
  WakaTimeConnectionState,
  WakaTimeCurrentActivity,
  WakaTimeHealthCheckResult,
  WakaTimeSettings,
  WakaTimeStatusSnapshot,
  WakaTimeTodaySummary
} from '../../shared/wakatime/wakatime-types'
import { createWakaTimeCurrentActivity, resolveWakaTimeSkipStage } from './wakatime-cli-codec'
import {
  computeWakaTimeLaunchRetryDelayMs,
  runWakaTimeAiSync,
  runWakaTimeHeartbeatBatch,
  runWakaTimeTodayWithFallback
} from './wakatime-cli-runner'
import {
  buildWakaTimeHealthCheckResult,
  buildWakaTimeStatusSnapshot
} from './wakatime-health-check'
import { WakaTimeFlushTimer, WakaTimeHeartbeatBuffer } from './wakatime-heartbeat-buffer'
import {
  loadAndClearPendingWakaTimeHeartbeats,
  savePendingWakaTimeHeartbeats
} from './wakatime-pending-queue'
import { WakaTimeRuntimeEnvironment } from './wakatime-runtime-environment'

const TODAY_FETCH_THROTTLE_MS = 60_000
const AI_SYNC_DEBOUNCE_MS = 15_000
const WRITE_FLUSH_DELAY_MS = 2_000

export class WakaTimeHeartbeatEngine {
  private readonly onStatusChanged: () => void
  private readonly buffer = new WakaTimeHeartbeatBuffer()
  private readonly env: WakaTimeRuntimeEnvironment
  private settings: WakaTimeSettings
  private paused = false
  private connectionState: WakaTimeConnectionState = 'idle'
  private lastError: string | null = null
  private today: WakaTimeTodaySummary | null = null
  private lastTodayFetchAt = 0
  private currentActivity: WakaTimeCurrentActivity | null = null
  private activeSendPromise: Promise<void> | null = null
  private readonly flushTimer = new WakaTimeFlushTimer()
  private consecutiveLaunchFailures = 0
  private aiSyncTimer: ReturnType<typeof setTimeout> | null = null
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
    await this.refreshCredentials()
    const restored = await loadAndClearPendingWakaTimeHeartbeats()
    if (restored.length > 0) {
      this.buffer.requeueFront(restored)
      if (this.settings.enabled && !this.paused && this.env.apiKey) {
        this.scheduleFlush(this.settings.flushIntervalSeconds * 1000)
      }
    }
    if (this.settings.enabled && (this.env.apiKey || this.env.oauthToken)) {
      void this.ensureCliReady().then(() => void this.refreshToday(false))
    }
    this.onStatusChanged()
  }

  public updateSettings(next: WakaTimeSettings): void {
    const needsRefresh =
      this.settings.apiUrl !== next.apiUrl || (!this.settings.enabled && next.enabled)
    this.settings = next
    if (needsRefresh) {
      void this.refreshCredentials().then(() => {
        if (next.enabled && this.env.apiKey) {
          void this.ensureCliReady()
        }
        this.onStatusChanged()
      })
      return
    }
    this.onStatusChanged()
  }

  public async refreshCredentials(): Promise<void> {
    await this.env.refreshCredentials(this.settings.apiUrl)
    if (this.env.apiKey && this.connectionState === 'invalid-key') {
      this.connectionState = 'idle'
      this.lastError = null
      this.onStatusChanged()
    }
  }

  public togglePause(): boolean {
    this.paused = !this.paused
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

  public recordActivity(event: WakaTimeActivityEvent): void {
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
    this.scheduleFlush(
      event.isWrite ? WRITE_FLUSH_DELAY_MS : this.settings.flushIntervalSeconds * 1000
    )
    this.onStatusChanged()
  }

  public scheduleAiHeartbeatSync(project?: string, projectFolder?: string): void {
    if (
      !this.settings.enabled ||
      this.paused ||
      !this.settings.syncAiHeartbeats ||
      !this.env.apiKey
    ) {
      return
    }
    clearTimeout(this.aiSyncTimer ?? undefined)
    this.aiSyncTimer = setTimeout(() => {
      this.aiSyncTimer = null
      void this.syncAi(project, projectFolder)
    }, AI_SYNC_DEBOUNCE_MS)
  }

  private async syncAi(project?: string, projectFolder?: string): Promise<void> {
    const cliPath = this.env.apiKey ? await this.ensureCliReady() : null
    if (!cliPath) {
      return
    }
    this.buffer.recordCliCall(
      await runWakaTimeAiSync({ cliPath, baseArgs: this.env.baseCliArgs(), project, projectFolder })
    )
    this.onStatusChanged()
  }

  public async flush(): Promise<void> {
    this.flushTimer.clear()
    if (this.activeSendPromise || this.buffer.queuedCount === 0) {
      return
    }
    if (!this.env.apiKey) {
      await this.refreshCredentials()
    }
    const cliPath = this.env.apiKey ? await this.ensureCliReady() : null
    if (!cliPath) {
      return
    }
    const batch = this.buffer.drain()
    const sendPromise = this.sendBatch(cliPath, batch)
    this.activeSendPromise = sendPromise
    try {
      await sendPromise
    } finally {
      if (this.activeSendPromise === sendPromise) {
        this.activeSendPromise = null
      }
    }
  }

  private async sendBatch(cliPath: string, batch: WakaTimeActivityEvent[]): Promise<void> {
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
      this.buffer.recordCliCall(outcome.cliCall)
      this.buffer.recordEvent(
        outcome.pipelineStage,
        primary.source,
        primary.entity,
        debug,
        primary.category,
        outcome.lastError ?? undefined
      )
      if (outcome.sentCount > 0) {
        this.consecutiveLaunchFailures = 0
        this.sentCountSession += outcome.sentCount
        this.lastSentAt = Date.now()
        void this.refreshToday(false)
      } else if (outcome.pipelineStage === 'send_offline') {
        this.consecutiveLaunchFailures = 0
      } else if (outcome.cliCall.exitCode === null) {
        this.buffer.requeueFront(batch)
        this.consecutiveLaunchFailures += 1
        retryDelayMs = computeWakaTimeLaunchRetryDelayMs(
          this.settings.flushIntervalSeconds,
          this.consecutiveLaunchFailures
        )
      }
    } finally {
      if (this.buffer.queuedCount > 0) {
        this.scheduleFlush(retryDelayMs ?? this.settings.flushIntervalSeconds * 1000)
      }
      this.onStatusChanged()
    }
  }

  public async refreshToday(force: boolean): Promise<WakaTimeTodaySummary | null> {
    const now = Date.now()
    const hasAuth = Boolean(this.env.oauthToken || this.env.apiKey)
    if (!hasAuth || (!force && now - this.lastTodayFetchAt < TODAY_FETCH_THROTTLE_MS)) {
      return hasAuth ? this.today : null
    }
    this.lastTodayFetchAt = now
    const result = await runWakaTimeTodayWithFallback({
      apiUrl: this.env.apiUrl,
      oauthToken: this.env.oauthToken,
      pluginUserAgent: this.env.pluginUserAgent,
      ensureCliReady: () => this.ensureCliReady(),
      baseArgs: () => this.env.baseCliArgs()
    })
    if (!result) {
      return this.today
    }
    this.buffer.recordCliCall(result.cliCall)
    if (result.summary) {
      this.today = result.summary
      if (this.connectionState === 'idle') {
        this.connectionState = 'connected'
      }
      this.onStatusChanged()
    }
    return this.today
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
      today: this.today,
      currentActivity: this.currentActivity,
      buffer: this.buffer,
      sentCountSession: this.sentCountSession,
      lastSentAt: this.lastSentAt
    })
  }

  public async dispose(): Promise<void> {
    clearTimeout(this.aiSyncTimer ?? undefined)
    this.aiSyncTimer = null
    this.flushTimer.clear()
    await this.activeSendPromise?.catch(() => {})
    await this.flush()
    if (this.buffer.queuedCount > 0) {
      await savePendingWakaTimeHeartbeats(this.buffer.drain()).catch(() => {})
    }
  }

  private scheduleFlush(delayMs: number): void {
    this.flushTimer.schedule(delayMs, () => void this.flush())
  }
}
