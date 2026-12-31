import { readFile, stat } from 'node:fs/promises'
import { AgentTokenUsageReporter } from '../reporting/token-usage/agent-token-usage-reporter'
import { join, parse } from 'node:path'
import type { UsageStoreHost } from '../usage-store-host'
import { UsageCacheSnapshotWriter } from '../cache/usage-cache-snapshot-writer'
import {
  createWorktreeRefs,
  getUsageWorktreeFingerprint
} from '../worktree-attribution/usage-worktree-refs'
import { UsageInlineCachePreservation } from '../cache/usage-inline-cache-preservation'
import { usageSourceCachePath } from '../cache/usage-source-cache-file'
import { readUsageCacheJson } from '../cache/usage-cache-json'
import type {
  UsageProviderStoreState,
  UsageProviderStoreLifecycleConfig,
  PublicUsageProviderScanState,
  UsageTodayTotals
} from './usage-provider-store-contract'
import { formatLocalDay } from '../reporting/range-query/usage-calendar-range'
import { unrefTimer } from '#shared/timers/unref-timer'
import { isFileMissing } from '#shared/errors/errno-code'
import { errorMessage } from '#shared/errors/error-message'

const STALE_MS = 5 * 60_000
// Release heavy in-memory session/daily histories after inactivity; data stays durable on disk.
const IDLE_UNLOAD_MS = 2 * 60_000
// Keep large cache parsing on the worker; small reports use async reads on the caller thread.
const MAIN_THREAD_PARSE_MAX_BYTES = 8 * 1024 * 1024

type CachedTodayTotals = {
  totals: UsageTodayTotals
  worktreeFingerprint: string | null
}

export abstract class UsageProviderStoreLifecycle<
  SourceKey extends string,
  State extends UsageProviderStoreState<SourceKey>,
  DataPresenceKey extends string
> {
  // Per-source records belong to the worker and are excluded from report state.
  protected state: State
  private loadPromise: Promise<void> | null = null
  private readonly schemaVersion: number
  private scanPromise: Promise<void> | null = null
  private stopping = false
  private tokenReporter: AgentTokenUsageReporter | null = null
  private readonly writer: UsageCacheSnapshotWriter
  private readonly inlineCache = new UsageInlineCachePreservation()
  private idleUnloadTimer: ReturnType<typeof setTimeout> | null = null
  private pendingWrites = 0
  private writeGeneration = 0
  private hasUnpersistedState = false
  private unloadedHasAnyData = false
  private cachedTodayTotals: CachedTodayTotals | null = null

  constructor(
    protected readonly host: UsageStoreHost,
    private readonly config: UsageProviderStoreLifecycleConfig<SourceKey, State, DataPresenceKey>
  ) {
    this.writer = new UsageCacheSnapshotWriter(config.logTag, config.resolveCacheFile)
    const defaults = config.createDefaultState()
    this.schemaVersion = defaults.schemaVersion
    this.state = defaults
  }

  /** Lazily loads persisted state once; unqueried providers never read disk. */
  protected ensureLoaded(): Promise<void> {
    if (!this.loadPromise) {
      const loading = this.load().finally(() => {
        if (this.loadPromise === loading) {
          this.scheduleIdleUnload()
        }
      })
      this.loadPromise = loading
    } else {
      this.scheduleIdleUnload()
    }
    return this.loadPromise
  }

  /** Resolves once persisted state is in memory; synchronous readers must wait for it first. */
  whenLoaded(): Promise<void> {
    return this.ensureLoaded()
  }

  getScanState(): PublicUsageProviderScanState<DataPresenceKey> {
    const hasAnyData =
      this.unloadedHasAnyData ||
      this.state.sessions.length > 0 ||
      this.state.dailyAggregates.length > 0
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: TypeScript widens computed generic keys to Record<string, boolean>, while `dataPresenceKey` is `DataPresenceKey`.
    return {
      ...this.state.scanState,
      isScanning: this.scanPromise !== null,
      [this.config.dataPresenceKey]: hasAnyData
    } as PublicUsageProviderScanState<DataPresenceKey>
  }

  /** Await queued cache writes so quit does not drop the final snapshot. */
  stopScanAdmission(): void {
    this.stopping = true
    this.clearIdleUnloadTimer()
  }

  async settleScansForShutdown(): Promise<void> {
    await this.scanPromise
  }

  async flush(): Promise<void> {
    this.clearIdleUnloadTimer()
    if (this.loadPromise) {
      await this.loadPromise
    }
    await this.inlineCache.settle()
    await this.tokenReporter?.flush()
    await this.writer.flush()
  }

  async setEnabled(enabled: boolean): Promise<PublicUsageProviderScanState<DataPresenceKey>> {
    await this.ensureLoaded()
    if (this.stopping) {
      throw new Error(`${this.config.logTag} Usage store is stopping`)
    }
    this.cachedTodayTotals = null
    this.hasUnpersistedState = true
    this.state.scanState.enabled = enabled
    await this.writeToDisk()
    return this.getScanState()
  }

  /** Answers status-bar spend polls from a tiny cached summary while fresh so unloaded histories stay off heap. */
  protected async readTodayTotalsCached(
    compute: (day: string) => UsageTodayTotals,
    rescanMs = STALE_MS
  ): Promise<UsageTodayTotals | null> {
    const today = formatLocalDay(new Date())
    const cached = this.cachedTodayTotals
    const lastCompleted = this.state.scanState.lastScanCompletedAt
    if (
      cached &&
      cached.totals.day === today &&
      this.state.scanState.enabled &&
      lastCompleted !== null &&
      Date.now() - lastCompleted < rescanMs
    ) {
      if (rescanMs > STALE_MS) {
        return cached.totals
      }
      const catalog = await this.host.readCatalog()
      this.host.signal.throwIfAborted()
      const fingerprint = getUsageWorktreeFingerprint(new Map(catalog.worktreesByRepo))
      if (fingerprint === cached.worktreeFingerprint) {
        return cached.totals
      }
    }
    if (rescanMs > STALE_MS) {
      await this.whenLoaded()
      const completed = this.state.scanState.lastScanCompletedAt
      if (!completed || Date.now() - completed >= rescanMs) {
        await this.refresh(false)
      }
    } else {
      await this.refresh(false)
    }
    if (!this.state.scanState.enabled) {
      this.cachedTodayTotals = null
      return null
    }
    const day = formatLocalDay(new Date())
    const totals = compute(day)
    this.cachedTodayTotals = { totals, worktreeFingerprint: this.state.worktreeFingerprint }
    this.scheduleIdleUnload()
    return totals
  }

  async refresh(force = false): Promise<PublicUsageProviderScanState<DataPresenceKey>> {
    await this.ensureLoaded()
    if (this.stopping || !this.state.scanState.enabled) {
      return this.getScanState()
    }
    const catalog = await this.host.readCatalog()
    this.host.signal.throwIfAborted()
    const currentWorktreeFingerprint = getUsageWorktreeFingerprint(new Map(catalog.worktreesByRepo))
    if (!force && this.state.scanState.lastScanCompletedAt) {
      const ageMs = Date.now() - this.state.scanState.lastScanCompletedAt
      if (ageMs < STALE_MS && this.state.worktreeFingerprint === currentWorktreeFingerprint) {
        return this.getScanState()
      }
    }
    if (this.stopping || !this.state.scanState.enabled) {
      return this.getScanState()
    }
    await this.runScan(catalog)
    return this.getScanState()
  }

  protected writeToDisk(): Promise<void> {
    this.pendingWrites += 1
    const generation = ++this.writeGeneration
    return this.inlineCache
      .write(
        this.config.resolveCacheFile(),
        () => this.state.scanState.enabled,
        this.writer,
        () => this.serializeReport()
      )
      .then(() => {
        if (generation === this.writeGeneration) {
          this.hasUnpersistedState = false
        }
      })
      .finally(() => {
        this.pendingWrites = Math.max(0, this.pendingWrites - 1)
        this.scheduleIdleUnload()
      })
  }

  private clearIdleUnloadTimer(): void {
    if (this.idleUnloadTimer !== null) {
      clearTimeout(this.idleUnloadTimer)
      this.idleUnloadTimer = null
    }
  }

  private scheduleIdleUnload(): void {
    this.clearIdleUnloadTimer()
    if (
      this.stopping ||
      !this.loadPromise ||
      (this.state.sessions.length === 0 && this.state.dailyAggregates.length === 0)
    ) {
      return
    }
    this.idleUnloadTimer = setTimeout(() => {
      this.idleUnloadTimer = null
      this.unloadIfIdle()
    }, IDLE_UNLOAD_MS)
    unrefTimer(this.idleUnloadTimer)
  }

  private unloadIfIdle(): void {
    if (
      this.stopping ||
      !this.loadPromise ||
      this.scanPromise !== null ||
      this.pendingWrites > 0 ||
      this.hasUnpersistedState ||
      this.inlineCache.active
    ) {
      return
    }
    if (this.state.sessions.length === 0 && this.state.dailyAggregates.length === 0) {
      return
    }
    this.unloadedHasAnyData = true
    this.state = { ...this.state, sessions: [], dailyAggregates: [] }
    this.loadPromise = null
  }

  private serializeReport(): string {
    if (this.config.serializeReport) {
      return this.config.serializeReport(this.state)
    }
    const { [this.config.sourceKey]: _sources, ...report } = this.state
    return JSON.stringify(report)
  }

  private applyReport(text: string, parsed?: State, verified = false): void | Promise<void> {
    const report = this.config.parseReport
      ? this.config.parseReport(text, parsed, verified)
      : (parsed ?? JSON.parse(text))
    if (report instanceof Promise) {
      return report.then((state) => {
        this.state = this.normalizeReport(state)
        this.unloadedHasAnyData = false
        this.cachedTodayTotals = null
      })
    }
    this.state = this.normalizeReport(report)
    this.unloadedHasAnyData = false
    this.cachedTodayTotals = null
  }

  private async load(): Promise<void> {
    const cacheFile = this.config.resolveCacheFile()
    try {
      if (this.stopping) {
        return
      }
      if ((await stat(cacheFile)).size > MAIN_THREAD_PARSE_MAX_BYTES) {
        await this.loadOnWorker(cacheFile)
        return
      }
      const text = await readFile(cacheFile, 'utf-8')
      const parsed: State = JSON.parse(text)
      if (
        Array.isArray(parsed[this.config.sourceKey]) &&
        parsed[this.config.sourceKey].length > 0
      ) {
        await this.loadOnWorker(cacheFile)
        return
      }
      await this.applyReport(text, parsed)
    } catch (error) {
      if (!isFileMissing(error)) {
        console.error(`${this.config.logTag} Failed to load persisted state:`, error)
      }
    }
  }

  private async loadOnWorker(cacheFile: string): Promise<void> {
    if (this.stopping) {
      return
    }
    try {
      let fallback = false
      let fallbackState: State | null = null
      const { reportText, migrated, reportIntegrityVerified } = await Promise.resolve()
        .then(() =>
          this.config.splitCacheFile({
            cacheFile,
            sourceKey: this.config.sourceKey,
            ...(this.config.providerId ? { providerId: this.config.providerId } : {})
          })
        )
        .catch(async (error: unknown) => {
          // Stopping cancels the worker on purpose; reading the whole cache here would be wasted.
          if (this.stopping) {
            return { reportText: null, migrated: false, reportIntegrityVerified: false }
          }
          // Preserve usage history when the worker cannot start.
          console.warn(`${this.config.logTag} Reading the usage cache on the main thread:`, error)
          fallback = true
          const loaded = this.config.readFallbackCache
            ? await this.config.readFallbackCache(cacheFile)
            : { state: await readUsageCacheJson<State>(cacheFile), integrityVerified: false }
          fallbackState = loaded.state
          if (!fallbackState) {
            throw new Error('Saved usage cache is invalid')
          }
          return {
            reportText: '',
            migrated: false,
            reportIntegrityVerified: loaded.integrityVerified
          }
        })
      if (reportText === null) {
        return
      }
      const parsed: State = fallbackState ?? JSON.parse(reportText)
      this.inlineCache.active =
        fallback &&
        !('usageIntegrity' in parsed) &&
        Array.isArray(parsed[this.config.sourceKey]) &&
        parsed[this.config.sourceKey].length > 0
      await this.applyReport(reportText, parsed, reportIntegrityVerified === true)
      if (migrated) {
        // Future launches can read the compact report without the worker.
        await this.writeToDisk().catch(() => {})
      }
    } catch (error) {
      console.error(`${this.config.logTag} Failed to load persisted state, starting fresh:`, error)
    }
  }

  private normalizeReport(parsed: State): State {
    const defaults = this.config.createDefaultState()
    return this.config.normalizeState({
      ...defaults,
      ...parsed,
      [this.config.sourceKey]: [],
      scanState: { ...defaults.scanState, ...parsed.scanState }
    })
  }

  private async runScan(
    catalog: Awaited<ReturnType<UsageStoreHost['readCatalog']>>
  ): Promise<void> {
    if (this.scanPromise) {
      await this.scanPromise
      return
    }

    this.state.scanState.lastScanStartedAt = Date.now()
    this.state.scanState.lastScanError = null

    // Assign before yielding so concurrent refreshes share one scan.
    this.scanPromise = (async () => {
      try {
        const { repoIds, worktreesByRepo: entries } = catalog
        this.host.signal.throwIfAborted()
        const worktreesByRepo = new Map(entries)
        const worktreeFingerprint = getUsageWorktreeFingerprint(worktreesByRepo)
        const result = await this.config.scan(
          createWorktreeRefs(
            repoIds.map((id) => ({ id })),
            worktreesByRepo
          ),
          {
            path: usageSourceCachePath(this.config.resolveCacheFile()),
            schemaVersion: this.schemaVersion,
            worktreeFingerprint
          }
        )
        this.state.sessions = result.sessions
        this.state.dailyAggregates = result.dailyAggregates
        this.state.worktreeFingerprint = worktreeFingerprint
        this.state.schemaVersion = this.schemaVersion
        this.inlineCache.active = false
        this.unloadedHasAnyData = false
        this.cachedTodayTotals = null
        this.hasUnpersistedState = true
        this.state.scanState.lastScanCompletedAt = Date.now()
        this.state.scanState.lastScanError = null
        // Persistence failures do not turn a successful source scan into a scan failure.
        await this.writeToDisk().catch(() => {})
        await this.reportTokenUsage()
      } catch (error) {
        if (this.stopping || this.host.signal.aborted) {
          return
        }
        this.hasUnpersistedState = true
        this.state.scanState.lastScanError = errorMessage(error)
        await this.writeToDisk().catch(() => {})
      } finally {
        this.scanPromise = null
        this.scheduleIdleUnload()
      }
    })()

    await this.scanPromise
  }

  private async reportTokenUsage(): Promise<void> {
    const config = this.config.tokenUsage
    if (!config) {
      return
    }
    try {
      if (!(await this.host.telemetry.isEnabled()) || !this.state.scanState.enabled) {
        return
      }
      if (!this.tokenReporter) {
        const { dir, name } = parse(this.config.resolveCacheFile())
        this.tokenReporter = new AgentTokenUsageReporter(
          join(dir, `${name}-token-usage-daily.json`),
          join(dir, `${name}-token-usage.json`),
          config.provider,
          this.host.telemetry
        )
      }
      await this.tokenReporter.report(config.selectDays(this.state))
    } catch {
      // Reporting failures must not invalidate a successful local usage scan.
      console.warn(
        '[agent-token-usage] Could not report token usage; will retry after the next scan'
      )
    }
  }
}
