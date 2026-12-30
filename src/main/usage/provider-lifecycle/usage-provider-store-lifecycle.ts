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
import { sealSessionDailyProjection } from '../reporting/session-daily-projection'
import type {
  UsageProviderStoreState,
  UsageProviderStoreLifecycleConfig,
  PublicUsageProviderScanState
} from './usage-provider-store-contract'
import { isFileMissing } from '../../../shared/errors/errno-code'
import { errorMessage } from '../../../shared/errors/error-message'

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
  private scanPromise: Promise<void> | null = null
  private stopping = false
  private migrated = false
  private tokenReporter: AgentTokenUsageReporter | null = null
  private readonly writer: UsageCacheSnapshotWriter
  private readonly inlineCache = new UsageInlineCachePreservation()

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
      this.loadPromise = this.load()
    }
    return this.loadPromise
  }

  /** Resolves once persisted state is in memory; synchronous readers must wait for it first. */
  whenLoaded(): Promise<void> {
    return this.ensureLoaded()
  }

  /** State for a query that must not write: a legacy cache is read but left for the next load to migrate. */
  protected async readStateWithoutMigrating(): Promise<State> {
    if (!this.loadPromise) {
      const persisted = await this.readPersisted(true)
      if (!this.loadPromise) {
        return persisted ?? this.state
      }
    }
    await this.loadPromise
    return this.state
  }

  getScanState(state: State = this.state): PublicUsageProviderScanState<DataPresenceKey> {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the computed key is the provider's own DataPresenceKey; TypeScript widens it to string.
    return {
      ...state.scanState,
      isScanning: this.scanPromise !== null,
      [this.config.dataPresenceKey]: state.sessions.length > 0 || state.dailyAggregates.length > 0
    } as PublicUsageProviderScanState<DataPresenceKey>
  }

  /** Await queued cache writes so quit does not drop the final snapshot. */
  stopScanAdmission(): void {
    this.stopping = true
  }

  async settleScansForShutdown(): Promise<void> {
    await this.scanPromise
  }

  async flush(): Promise<void> {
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
    this.state.scanState.enabled = enabled
    await this.writeToDisk()
    return this.getScanState()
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

  private async parseReport(text: string, parsed: State, verified = false): Promise<State> {
    return this.normalizeReport(
      this.config.parseReport ? await this.config.parseReport(text, parsed, verified) : parsed
    )
  }

  private async load(): Promise<void> {
    this.state = (await this.readPersisted(false)) ?? this.state
    if (this.migrated) {
      // Future launches can read the compact report without the worker.
      await this.writeToDisk().catch(() => {})
    }
  }

  private async readPersisted(readOnly: boolean): Promise<State | null> {
    const cacheFile = this.config.resolveCacheFile()
    try {
      if (this.stopping) {
        return null
      }
      if ((await stat(cacheFile)).size > MAIN_THREAD_PARSE_MAX_BYTES) {
        return await this.readOnWorker(cacheFile, readOnly)
      }
      const text = await readFile(cacheFile, 'utf-8')
      const parsed: State = JSON.parse(text)
      if (
        Array.isArray(parsed[this.config.sourceKey]) &&
        parsed[this.config.sourceKey].length > 0
      ) {
        return await this.readOnWorker(cacheFile, readOnly)
      }
      return await this.parseReport(text, parsed)
    } catch (error) {
      if (!isFileMissing(error)) {
        console.error(`${this.config.logTag} Failed to load persisted state:`, error)
      }
      return null
    }
  }

  private async readOnWorker(cacheFile: string, readOnly: boolean): Promise<State | null> {
    if (this.stopping) {
      return null
    }
    try {
      let fallback = false
      let fallbackState: State | null = null
      const { reportText, migrated, reportIntegrityVerified } = await Promise.resolve()
        .then(() =>
          this.config.splitCacheFile({
            cacheFile,
            sourceKey: this.config.sourceKey,
            ...(readOnly ? { readOnly } : {}),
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
        return null
      }
      const parsed: State = fallbackState ?? JSON.parse(reportText)
      if (!readOnly) {
        this.inlineCache.active =
          fallback &&
          !('usageIntegrity' in parsed) &&
          Array.isArray(parsed[this.config.sourceKey]) &&
          parsed[this.config.sourceKey].length > 0
      }
      const state = await this.parseReport(reportText, parsed, reportIntegrityVerified === true)
      this.migrated = migrated
      return state
    } catch (error) {
      console.error(`${this.config.logTag} Failed to load persisted state, starting fresh:`, error)
      return null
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
        this.state.sessionDaily = result.sessionDaily
        this.state.worktreeFingerprint = worktreeFingerprint
        this.state.schemaVersion = this.schemaVersion
        this.inlineCache.active = false
        this.state.scanState.lastScanCompletedAt = Date.now()
        if (this.state.sessionDaily) {
          this.state.sessionDaily = sealSessionDailyProjection(
            this.state.sessionDaily,
            this.state.scanState
          )
        }
        this.state.scanState.lastScanError = null
        // Persistence failures do not turn a successful source scan into a scan failure.
        await this.writeToDisk().catch(() => {})
        await this.reportTokenUsage()
      } catch (error) {
        if (this.stopping || this.host.signal.aborted) {
          return
        }
        this.state.scanState.lastScanError = errorMessage(error)
        await this.writeToDisk().catch(() => {})
      } finally {
        this.scanPromise = null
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
