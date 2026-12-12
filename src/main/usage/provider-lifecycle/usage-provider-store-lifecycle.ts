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
  PublicUsageProviderScanState
} from './usage-provider-store-contract'

const STALE_MS = 5 * 60_000
// Keep large cache parsing on the worker; small reports use async reads on the caller thread.
const MAIN_THREAD_PARSE_MAX_BYTES = 8 * 1024 * 1024

export abstract class UsageProviderStoreLifecycle<
  SourceKey extends string,
  State extends UsageProviderStoreState<SourceKey>,
  DataPresenceKey extends string
> {
  // Per-source records belong to the worker and are excluded from report state.
  protected state: State
  private loadPromise: Promise<void> | null = null
  private readonly schemaVersion: number
  private tracking = new AbortController()
  private activeScan: { signal: AbortSignal; force: boolean; promise: Promise<void> } | null = null
  private stopping = false
  private tokenReporter: AgentTokenUsageReporter | null = null
  private readonly writer: UsageCacheSnapshotWriter
  private readonly inlineCache = new UsageInlineCachePreservation()

  constructor(
    protected readonly host: UsageStoreHost,
    private readonly config: UsageProviderStoreLifecycleConfig<SourceKey, State, DataPresenceKey>
  ) {
    this.writer = new UsageCacheSnapshotWriter(config.logTag, config.resolveCacheFile)
    this.state = config.createDefaultState()
    this.schemaVersion = this.state.schemaVersion
  }

  /** Lazily loads persisted state once; unqueried providers never read disk. */
  protected ensureLoaded(): Promise<void> {
    this.loadPromise ??= this.load()
    return this.loadPromise
  }

  /** Resolves once persisted state is in memory; synchronous readers must wait for it first. */
  whenLoaded(): Promise<void> {
    return this.ensureLoaded()
  }

  getScanState(): PublicUsageProviderScanState<DataPresenceKey> {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The configured DataPresenceKey is the computed boolean property below.
    return {
      ...this.state.scanState,
      isScanning: this.activeScan !== null && !this.activeScan.signal.aborted,
      [this.config.dataPresenceKey]:
        this.state.sessions.length > 0 || this.state.dailyAggregates.length > 0
    } as PublicUsageProviderScanState<DataPresenceKey>
  }

  /** Await queued cache writes so quit does not drop the final snapshot. */
  stopScanAdmission(): void {
    this.stopping = true
    this.tracking.abort()
  }

  async settleScansForShutdown(): Promise<void> {
    await this.activeScan?.promise
  }

  async flush(): Promise<void> {
    await this.loadPromise
    await this.inlineCache.settle()
    await this.tokenReporter?.flush()
    await this.writer.flush()
  }

  async setEnabled(enabled: boolean): Promise<PublicUsageProviderScanState<DataPresenceKey>> {
    await this.ensureLoaded()
    if (this.stopping) {
      throw new Error(`${this.config.logTag} Usage store is stopping`)
    }
    if (!enabled) {
      this.tracking.abort()
      this.tracking = new AbortController()
    }
    this.state.scanState.enabled = enabled
    await this.writeToDisk()
    return this.getScanState()
  }

  async refresh(force = false): Promise<PublicUsageProviderScanState<DataPresenceKey>> {
    await this.ensureLoaded()
    if (this.stopping || !this.state.scanState.enabled) {
      return this.getScanState()
    }
    const signal = AbortSignal.any([this.tracking.signal, this.host.signal])
    const catalog = await this.host.readCatalog()
    // Drain cancelled work, or one cached scan before callers join a forced reread.
    const previous = this.activeScan
    const bypass = force && this.config.forceRereadsSources
    if (previous && (previous.signal.aborted || (bypass && !previous.force))) {
      await previous.promise
    }
    if (signal.aborted) {
      return this.getScanState()
    }
    if (this.activeScan) {
      await this.activeScan.promise
      return this.getScanState()
    }
    const currentWorktreeFingerprint = getUsageWorktreeFingerprint(new Map(catalog.worktreesByRepo))
    if (!force && this.state.scanState.lastScanCompletedAt) {
      const ageMs = Date.now() - this.state.scanState.lastScanCompletedAt
      if (ageMs < STALE_MS && this.state.worktreeFingerprint === currentWorktreeFingerprint) {
        return this.getScanState()
      }
    }
    await this.runScan(catalog, signal, force)
    return this.getScanState()
  }

  protected writeToDisk(): Promise<void> {
    return this.inlineCache.write(
      this.config.resolveCacheFile(),
      () => this.state.scanState.enabled,
      this.writer,
      () => this.serializeReport()
    )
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
      })
    }
    this.state = this.normalizeReport(report)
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
      if (!isMissingFileError(error)) {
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
    catalog: Awaited<ReturnType<UsageStoreHost['readCatalog']>>,
    signal: AbortSignal,
    force: boolean
  ): Promise<void> {
    this.state.scanState.lastScanStartedAt = Date.now()
    this.state.scanState.lastScanError = null

    // Assign before yielding so concurrent refreshes share one scan.
    const promise = Promise.resolve().then(async () => {
      try {
        signal.throwIfAborted()
        const { repoIds, worktreesByRepo: entries } = catalog
        const worktreesByRepo = new Map(entries)
        const worktreeFingerprint = getUsageWorktreeFingerprint(worktreesByRepo)
        const repos = repoIds.map((id) => ({ id }))
        const result = await this.config.scan(
          createWorktreeRefs(repos, worktreesByRepo),
          {
            path: usageSourceCachePath(this.config.resolveCacheFile()),
            schemaVersion: this.schemaVersion,
            worktreeFingerprint
          },
          signal,
          force
        )
        signal.throwIfAborted()
        this.state.sessions = result.sessions
        this.state.dailyAggregates = result.dailyAggregates
        this.state.worktreeFingerprint = worktreeFingerprint
        this.state.schemaVersion = this.schemaVersion
        this.inlineCache.active = false
        this.state.scanState.lastScanCompletedAt = Date.now()
        this.state.scanState.lastScanError = null
        // Persistence failures do not turn a successful source scan into a scan failure.
        await this.writeToDisk().catch(() => {})
        await this.reportTokenUsage()
      } catch (error) {
        if (signal.aborted) {
          return
        }
        this.state.scanState.lastScanError = error instanceof Error ? error.message : String(error)
        await this.writeToDisk().catch(() => {})
      } finally {
        this.activeScan = null
      }
    })
    this.activeScan = { signal, force, promise }
    await promise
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

function isMissingFileError(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}
