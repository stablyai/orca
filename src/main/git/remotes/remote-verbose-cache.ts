import { normalizeRuntimePathForComparison } from '../../../shared/file-access/cross-platform-path'
import { wslDistroForCommand } from '../../../shared/file-access/wsl-paths'
import type { GitAdmissionTier } from '../../../shared/rpc-contract/source-control/git-admission-tier-params'
import { readEffectiveLocalGitConfigSignature } from './effective-git-config-signature'
import { gitExecFileAsync } from '../command-runner/git-exec-file'
import { routeLocalGitOptions } from '../command-runner/host-routing/local-git-runtime-route'
import { withRepositoryGitCause } from '../repository-git-cause'
import { runCoalescedProbe, type CoalescedProbes } from './coalesced-probe'
import { REMOTE_URL_PROBE_TIMEOUT_MS } from './remote-git-probe-timeout'
import { isRemoteListingKnownEmpty } from './remote-name-listing'

const SIGNED_REMOTE_VERBOSE_TTL_MS = 5 * 60_000
const REMOTE_VERBOSE_CACHE_MAX_ENTRIES = 512

type CachedRemoteVerbose = {
  stdout: string
  configSignature: string
  expiresAt: number
}

export type RemoteVerboseReadOptions = {
  wslDistro?: string
  hostGit?: true
  admissionTier?: GitAdmissionTier
  timeoutMs?: number
  signal?: AbortSignal
  causeFamily?: 'refs' | 'catalog'
}

const remoteVerboseCache = new Map<string, CachedRemoteVerbose>()
const remoteVerboseInFlight: CoalescedProbes<string> = new Map()

/** @internal - exposed for tests only */
export function _resetRemoteVerboseCache(): void {
  remoteVerboseCache.clear()
  remoteVerboseInFlight.clear()
}

function remoteVerboseCacheKey(
  repoPath: string,
  effectiveWslDistro: string | undefined,
  hostGit: boolean
): string {
  return `local:${effectiveWslDistro ?? 'host'}\0${hostGit ? 'hostGit' : 'auto'}\0${normalizeRuntimePathForComparison(repoPath)}`
}

function pruneRemoteVerboseCache(now: number): void {
  for (const [key, entry] of remoteVerboseCache) {
    if (entry.expiresAt <= now) {
      remoteVerboseCache.delete(key)
    }
  }
  while (remoteVerboseCache.size > REMOTE_VERBOSE_CACHE_MAX_ENTRIES) {
    const oldestKey = remoteVerboseCache.keys().next().value
    if (oldestKey === undefined) {
      return
    }
    remoteVerboseCache.delete(oldestKey)
  }
}

/**
 * Reads `git remote -v` with config-signature caching (5m TTL) and in-flight coalescing across callers.
 * Unsigned runtimes (WSL/UNC/hostGit) share in-flight reads only and never cache stale results.
 */
export async function readCachedRemoteVerbose(
  repoPath: string,
  options: RemoteVerboseReadOptions = {}
): Promise<string> {
  options.signal?.throwIfAborted()
  const routed = routeLocalGitOptions({
    cwd: repoPath,
    ...(options.wslDistro ? { wslDistro: options.wslDistro } : {}),
    ...(options.hostGit ? { hostGit: options.hostGit } : {})
  })
  const effectiveWslDistro = options.hostGit
    ? undefined
    : (wslDistroForCommand(repoPath) ?? routed.wslDistro ?? undefined)
  const hostGit = options.hostGit === true
  const configContext = {
    repoPath,
    connectionId: null,
    ...(effectiveWslDistro ? { wslDistro: effectiveWslDistro } : {})
  }
  const cacheKey = remoteVerboseCacheKey(repoPath, effectiveWslDistro, hostGit)
  const now = Date.now()
  pruneRemoteVerboseCache(now)
  const configSignatureBefore =
    effectiveWslDistro || hostGit
      ? undefined
      : await readEffectiveLocalGitConfigSignature(configContext)
  options.signal?.throwIfAborted()
  const cached = remoteVerboseCache.get(cacheKey)
  if (cached && cached.expiresAt > now) {
    if (configSignatureBefore !== undefined && configSignatureBefore === cached.configSignature) {
      return cached.stdout
    }
    remoteVerboseCache.delete(cacheKey)
  }

  // When a local repo already has a fresh config-signed empty remote listing, skip spawning `remote -v`.
  if (!effectiveWslDistro && !hostGit && !options.signal) {
    const knownEmpty = await isRemoteListingKnownEmpty(
      repoPath,
      null,
      options.admissionTier ? { admissionTier: options.admissionTier } : {}
    )
    if (knownEmpty) {
      return ''
    }
  }

  const effectiveTimeoutMs = options.timeoutMs ?? REMOTE_URL_PROBE_TIMEOUT_MS
  const runRead = async (): Promise<{ stdout: string; executedBinary: string | undefined }> => {
    let executedBinary: string | undefined
    const { stdout } = await withRepositoryGitCause(
      repoPath,
      {
        ...(effectiveWslDistro ? { wslDistro: effectiveWslDistro } : {}),
        ...(hostGit ? { hostGit: true as const } : {}),
        ...(options.admissionTier ? { admissionTier: options.admissionTier } : {})
      },
      { family: options.causeFamily ?? 'refs', reason: 'remote-probe', cache: 'miss' },
      () =>
        gitExecFileAsync(['remote', '-v'], {
          cwd: repoPath,
          timeout: effectiveTimeoutMs,
          observeResolvedBinary: (binary) => {
            executedBinary = binary
          },
          ...(options.signal ? { signal: options.signal } : {}),
          ...(effectiveWslDistro ? { wslDistro: effectiveWslDistro } : {}),
          ...(hostGit ? { hostGit: true as const } : {}),
          ...(options.admissionTier ? { admissionTier: options.admissionTier } : {})
        })
    )
    return { stdout, executedBinary }
  }

  if (options.signal) {
    const { stdout, executedBinary } = await runRead()
    if (configSignatureBefore !== undefined) {
      // Pin after-signature to the host Git binary that actually produced stdout so an async
      // directory cooldown cannot label preferred-Git output with fallback-Git config.
      const configSignatureAfter = await readEffectiveLocalGitConfigSignature(
        configContext,
        executedBinary ? { gitExecutablePath: executedBinary } : undefined
      )
      if (configSignatureAfter === configSignatureBefore) {
        remoteVerboseCache.set(cacheKey, {
          stdout,
          configSignature: configSignatureAfter,
          expiresAt: Date.now() + SIGNED_REMOTE_VERBOSE_TTL_MS
        })
        pruneRemoteVerboseCache(Date.now())
      }
    }
    return stdout
  }

  const inFlightKey = `${cacheKey}\0${configSignatureBefore ?? ''}\0${options.admissionTier ?? ''}\0${effectiveTimeoutMs}`
  return runCoalescedProbe(remoteVerboseInFlight, inFlightKey, async (ownsKey) => {
    const { stdout, executedBinary } = await runRead()
    if (ownsKey() && configSignatureBefore !== undefined) {
      const configSignatureAfter = await readEffectiveLocalGitConfigSignature(
        configContext,
        executedBinary ? { gitExecutablePath: executedBinary } : undefined
      )
      if (configSignatureAfter === configSignatureBefore) {
        const cachedAt = Date.now()
        remoteVerboseCache.set(cacheKey, {
          stdout,
          configSignature: configSignatureAfter,
          expiresAt: cachedAt + SIGNED_REMOTE_VERBOSE_TTL_MS
        })
        pruneRemoteVerboseCache(cachedAt)
      }
    }
    return stdout
  })
}
