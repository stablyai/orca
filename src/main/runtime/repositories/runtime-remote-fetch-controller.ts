import { canReportOriginBase, confirmedOriginBase } from './origin-base-fetch'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import type { GitExecOptions } from '../../git/command-runner/git-exec-options'
import type { LocalGitExecOptions } from '../../git/refs/resolution/repo-default-base-ref'
import { runRemoteTrackingBaseFetch } from './runtime-remote-tracking-base-fetch'
import { getCanonicalRepoKey } from '../../git/repositories/canonical-repo-key'
import type { CanonicalRepoKeyOptions } from '../../git/repositories/canonical-repo-key'
import {
  armLocalRepoRefMaintenance,
  setRepoRefMaintenanceBusyProbe
} from '../../git/refs/maintenance/local-repo-ref-maintenance'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { isMaxBufferOverflowError } from '../../git/command-runner/process-capture/max-buffer-overflow'
import { setBoundedMapEntry } from './remote-fetch-cache'
import { withRepositoryGitCause } from '../../git/repository-git-cause'
import { probeExactCommitRef } from '../../git/worktrees/creation/worktree-base-ref-probe'
import { resolveRemoteTrackingBase } from './remote-tracking-base-resolution'

export type RemoteFetchResult =
  | { ok: true; cached?: boolean }
  | { ok: false; errorKind: 'git_error' }

export type RemoteTrackingBase = {
  remote: string
  branch: string
  ref: string
  base: string
}

// Why: reuse recent fetches across create and drift probes without hiding remote changes for long.
const FETCH_FRESHNESS_MS = 30_000
// Why: a credential-manager prompt must not wedge worktree creation indefinitely.
const REMOTE_FETCH_TIMEOUT_MS = 60_000
const PREVIEW_FETCH_BUDGET_MS = 10_000
const REMOTE_FETCH_CACHE_MAX = 512

export class RuntimeRemoteFetchController {
  private readonly fetchInflight = new Map<string, Promise<RemoteFetchResult>>()
  private readonly remoteFetchQueueTail = new Map<string, Promise<RemoteFetchResult>>()
  private readonly fetchLastCompletedAt = new Map<string, number>()
  private readonly canonicalFetchKeyCache = new Map<string, string>()

  async getCanonicalRepoKey(
    repoPath: string,
    gitOptions: CanonicalRepoKeyOptions = {}
  ): Promise<string> {
    return getCanonicalRepoKey(repoPath, gitOptions)
  }

  async getCanonicalFetchKey(
    repoPath: string,
    remote: string,
    gitOptions: CanonicalRepoKeyOptions = {}
  ): Promise<string> {
    const runtimeKey = gitOptions.wslDistro ? `wsl:${gitOptions.wslDistro}` : 'local'
    const cacheKey = `${runtimeKey}::${repoPath}::${remote}`
    const cached = this.canonicalFetchKeyCache.get(cacheKey)
    const resolved = cached ?? `${await this.getCanonicalRepoKey(repoPath, gitOptions)}::${remote}`
    setBoundedMapEntry(this.canonicalFetchKeyCache, cacheKey, resolved, REMOTE_FETCH_CACHE_MAX)
    return resolved
  }

  private armRefMaintenance(repoPath: string, gitOptions: LocalGitExecOptions): void {
    void this.getCanonicalRepoKey(repoPath, gitOptions)
      .then((key) => {
        setRepoRefMaintenanceBusyProbe(key, () => this.hasInflightFetchForRepo(key))
        armLocalRepoRefMaintenance({
          key,
          repoPath,
          ...(gitOptions.wslDistro ? { wslDistro: gitOptions.wslDistro } : {})
        })
      })
      .catch(() => {})
  }

  private hasInflightFetchForRepo(repoKey: string): boolean {
    return [...this.remoteFetchQueueTail.keys()].some((key) => key.startsWith(`${repoKey}::`))
  }

  private enqueueRemoteFetch(
    remoteKey: string,
    runFetch: () => Promise<RemoteFetchResult>
  ): Promise<RemoteFetchResult> {
    const previous = this.remoteFetchQueueTail.get(remoteKey)
    const promise = previous ? previous.then(runFetch, runFetch) : runFetch()
    this.remoteFetchQueueTail.set(remoteKey, promise)
    promise.finally(() => {
      if (this.remoteFetchQueueTail.get(remoteKey) === promise) {
        this.remoteFetchQueueTail.delete(remoteKey)
      }
    })
    return promise
  }

  private getFreshFetchCompletedAt(key: string): number | null {
    const lastAt = this.fetchLastCompletedAt.get(key)
    if (lastAt === undefined) {
      return null
    }
    if (Date.now() - lastAt < FETCH_FRESHNESS_MS) {
      setBoundedMapEntry(this.fetchLastCompletedAt, key, lastAt, REMOTE_FETCH_CACHE_MAX)
      return lastAt
    }
    this.fetchLastCompletedAt.delete(key)
    return null
  }

  private rememberFreshFetchCompletedAt(key: string, completedAt = Date.now()): void {
    setBoundedMapEntry(this.fetchLastCompletedAt, key, completedAt, REMOTE_FETCH_CACHE_MAX)
  }

  async getOrStartRemoteFetch(
    repoPath: string,
    remote: string,
    gitOptions: LocalGitExecOptions = {},
    originBase?: string
  ): Promise<RemoteFetchResult> {
    const key = await this.getCanonicalFetchKey(repoPath, remote, gitOptions)
    if (this.getFreshFetchCompletedAt(key) !== null) {
      return { ok: true }
    }
    const existing = this.fetchInflight.get(key)
    if (existing) {
      return existing
    }
    const promise = this.enqueueRemoteFetch(key, async () => {
      const report =
        remote === 'origin' &&
        originBase &&
        (await canReportOriginBase(repoPath, originBase, gitOptions))
      return withRepositoryGitCause(
        repoPath,
        gitOptions,
        { family: 'fetch', reason: 'remote-fetch', cache: 'miss' },
        async () => {
          const options = { cwd: repoPath, ...gitOptions, timeout: REMOTE_FETCH_TIMEOUT_MS }
          if (report) {
            try {
              return await gitExecFileAsync(['fetch', '--porcelain', '--verbose', remote], options)
            } catch (error) {
              // A verbose listing can exceed the capture limit even when the normal fetch fits.
              if (!isMaxBufferOverflowError(error)) {
                throw error
              }
            }
          }
          await gitExecFileAsync(['fetch', remote], options)
          return { stdout: '' }
        }
      )
        .then(async ({ stdout }): Promise<RemoteFetchResult> => {
          const completedAt = Date.now()
          if (
            report &&
            originBase &&
            (await confirmedOriginBase(repoPath, originBase, stdout, gitOptions))
          ) {
            const baseKey = await this.getCanonicalFetchKey(
              repoPath,
              `base:origin:${originBase}`,
              gitOptions
            )
            this.rememberFreshFetchCompletedAt(baseKey, completedAt)
          }
          this.rememberFreshFetchCompletedAt(key, completedAt)
          return { ok: true }
        })
        .catch((err): RemoteFetchResult => {
          console.warn(`[fetchRemoteWithCache] ${remote} fetch failed for ${repoPath}:`, err)
          return { ok: false, errorKind: 'git_error' }
        })
    }).finally(() => {
      this.fetchInflight.delete(key)
      this.armRefMaintenance(repoPath, gitOptions)
    })
    this.fetchInflight.set(key, promise)
    return promise
  }

  async getOrStartRemoteTrackingBaseRefresh(
    repoPath: string,
    base: RemoteTrackingBase,
    gitOptions: LocalGitExecOptions = {}
  ): Promise<RemoteFetchResult> {
    const remoteKey = await this.getCanonicalFetchKey(repoPath, base.remote, gitOptions)
    const key = await this.getCanonicalFetchKey(
      repoPath,
      `base:${base.remote}:${base.branch}`,
      gitOptions
    )
    if (this.getFreshFetchCompletedAt(key) !== null) {
      return { ok: true, cached: true }
    }
    const existing = this.fetchInflight.get(key)
    if (existing) {
      return existing
    }
    const promise = this.enqueueRemoteFetch(remoteKey, async () => {
      if (this.getFreshFetchCompletedAt(key) !== null) {
        return { ok: true, cached: true }
      }
      return this.runExactBaseRefresh(repoPath, base, key, gitOptions)
    }).finally(() => {
      this.fetchInflight.delete(key)
      this.armRefMaintenance(repoPath, gitOptions)
    })
    this.fetchInflight.set(key, promise)
    return promise
  }

  async refreshRemoteTrackingBaseForPreview(
    repoPath: string,
    base: RemoteTrackingBase,
    gitOptions: LocalGitExecOptions = {}
  ): Promise<RemoteFetchResult> {
    const expiresAt = Date.now() + PREVIEW_FETCH_BUDGET_MS
    const expiry = new AbortController()
    const canStart = (): boolean => !expiry.signal.aborted && Date.now() < expiresAt
    const previewOptions = { ...gitOptions, signal: expiry.signal, canStart }
    const timer = setTimeout(() => expiry.abort(), PREVIEW_FETCH_BUDGET_MS)
    const operation = (async (): Promise<RemoteFetchResult> => {
      const remoteKey = await this.getCanonicalFetchKey(repoPath, base.remote, previewOptions)
      const key = await this.getCanonicalFetchKey(
        repoPath,
        `base:${base.remote}:${base.branch}`,
        previewOptions
      )
      if (!canStart()) {
        return { ok: false, errorKind: 'git_error' }
      }
      if (this.getFreshFetchCompletedAt(key) !== null) {
        return { ok: true }
      }
      const normal = this.fetchInflight.get(key)
      if (normal) {
        return normal
      }
      return this.enqueueRemoteFetch(remoteKey, () => {
        const remainingMs = expiresAt - Date.now()
        if (!canStart() || remainingMs <= 0) {
          return Promise.resolve<RemoteFetchResult>({ ok: false, errorKind: 'git_error' })
        }
        if (this.getFreshFetchCompletedAt(key) !== null) {
          return Promise.resolve<RemoteFetchResult>({ ok: true })
        }
        return withRepositoryGitCause(
          repoPath,
          gitOptions,
          { family: 'fetch', reason: 'conflict-preview', cache: 'refresh' },
          () => this.runExactBaseRefresh(repoPath, base, key, previewOptions, remainingMs)
        )
      }).finally(() => this.armRefMaintenance(repoPath, gitOptions))
    })()
    try {
      return await waitForPromiseWithSignal(operation, expiry.signal)
    } catch {
      return { ok: false, errorKind: 'git_error' }
    } finally {
      clearTimeout(timer)
    }
  }

  private runExactBaseRefresh(
    repoPath: string,
    base: RemoteTrackingBase,
    key: string,
    gitOptions: LocalGitExecOptions & Pick<GitExecOptions, 'signal' | 'canStart'>,
    timeout = REMOTE_FETCH_TIMEOUT_MS
  ): Promise<RemoteFetchResult> {
    return runRemoteTrackingBaseFetch(repoPath, base, gitOptions, timeout)
      .then((): RemoteFetchResult => {
        this.rememberFreshFetchCompletedAt(key)
        return { ok: true }
      })
      .catch((err): RemoteFetchResult => {
        console.warn(
          `[refreshRemoteTrackingBase] ${base.base} refresh failed for ${repoPath}:`,
          err
        )
        return { ok: false, errorKind: 'git_error' }
      })
  }

  async fetchRemoteWithCache(
    repoPath: string,
    remote: string,
    gitOptions: LocalGitExecOptions = {},
    originBase?: string
  ): Promise<void> {
    await this.getOrStartRemoteFetch(repoPath, remote, gitOptions, originBase)
  }

  async resolveRemoteTrackingBase(
    repoPath: string,
    baseBranch: string,
    gitOptions: LocalGitExecOptions = {}
  ): Promise<RemoteTrackingBase | null> {
    return resolveRemoteTrackingBase(repoPath, baseBranch, gitOptions)
  }

  async hasRemoteTrackingRef(
    repoPath: string,
    base: RemoteTrackingBase,
    gitOptions: LocalGitExecOptions = {}
  ): Promise<boolean> {
    const probe = await withRepositoryGitCause(
      repoPath,
      gitOptions,
      { family: 'refs', reason: 'remote-probe', cache: 'uncached' },
      () =>
        probeExactCommitRef(
          (gitArgs) => gitExecFileAsync(gitArgs, { cwd: repoPath, ...gitOptions }),
          base.ref
        )
    )
    return probe.status === 'present'
  }
}
