import type { GitUpstreamStatus } from '../../../../shared/git/status/git-status-types'
import {
  type EffectiveGitUpstream,
  type GitCommandRunner,
  getGitUpstreamStatusForUpstreamName,
  resolveGitUpstreamStatus
} from '#shared/git/remotes/git-effective-upstream'
import { splitRemoteBranchName } from '../../../../shared/git/remotes/git-remote-branch-name'

import {
  type GitRuntimeOptions,
  gitReadOptionsForWorktree
} from '../../command-runner/git-runtime-options'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import {
  MAX_EFFECTIVE_UPSTREAM_NEGATIVE_CACHE_ENTRIES,
  effectiveUpstreamStatusInFlight,
  getEffectiveUpstreamStatusCacheKey,
  getEffectiveUpstreamStatusWriteGeneration,
  readCachedEffectiveUpstreamStatus,
  registerEffectiveUpstreamStatusRepoKey,
  rememberEffectiveUpstreamStatus,
  resolveEffectiveUpstreamRepoKey,
  trimEffectiveUpstreamStatusGeneration
} from './effective-upstream-status-cache'
import { isOnlyBranchForFormerName, tracksFormerBranchName } from './former-branch-name'
import {
  RESOLVED_UPSTREAM_NAME_CACHE_TTL_MS,
  resolvedUpstreamNameCache
} from './resolved-upstream-name-cache'

export function getShortBranchName(branch: string | undefined): string | null {
  const prefix = 'refs/heads/'
  return branch?.startsWith(prefix) ? branch.slice(prefix.length) : null
}

export async function readOrProbeEffectiveUpstreamStatus(
  worktreePath: string,
  branchName: string,
  upstreamName: string | undefined,
  isUpstreamGone: boolean,
  options: GitRuntimeOptions = {},
  bypassCache = false
): Promise<GitUpstreamStatus> {
  const cacheKey = getEffectiveUpstreamStatusCacheKey(
    worktreePath,
    branchName,
    upstreamName,
    isUpstreamGone,
    options
  )
  if (!bypassCache) {
    const cached = readCachedEffectiveUpstreamStatus(cacheKey, Date.now())
    if (cached) {
      return cached
    }

    const inFlight = effectiveUpstreamStatusInFlight.get(cacheKey)
    if (inFlight) {
      return inFlight
    }
  }

  const repoKey = await resolveEffectiveUpstreamRepoKey(worktreePath, options)
  if (!bypassCache) {
    const cached = readCachedEffectiveUpstreamStatus(cacheKey, Date.now())
    if (cached) {
      return cached
    }
    const inFlight = effectiveUpstreamStatusInFlight.get(cacheKey)
    if (inFlight) {
      return inFlight
    }
  }
  registerEffectiveUpstreamStatusRepoKey(cacheKey, repoKey)
  const writeGeneration = getEffectiveUpstreamStatusWriteGeneration(cacheKey, repoKey)
  const probe = probeOrRevalidateEffectiveUpstreamStatus(
    cacheKey,
    worktreePath,
    branchName,
    writeGeneration,
    repoKey,
    options,
    bypassCache
  ).then((result) => {
    rememberEffectiveUpstreamStatus(
      cacheKey,
      result.status,
      Date.now(),
      result.probedSameNameOriginRef,
      writeGeneration,
      repoKey
    )
    return result.status
  })
  if (!bypassCache) {
    effectiveUpstreamStatusInFlight.set(cacheKey, probe)
  }
  try {
    return await probe
  } finally {
    if (effectiveUpstreamStatusInFlight.get(cacheKey) === probe) {
      effectiveUpstreamStatusInFlight.delete(cacheKey)
      trimEffectiveUpstreamStatusGeneration()
    }
  }
}

async function probeOrRevalidateEffectiveUpstreamStatus(
  cacheKey: string,
  worktreePath: string,
  branchName: string,
  writeGeneration: number,
  repoKey: string | null,
  options: GitRuntimeOptions = {},
  bypassCache = false
): Promise<{ status: GitUpstreamStatus; probedSameNameOriginRef: boolean }> {
  const now = Date.now()
  const cached = resolvedUpstreamNameCache.get(cacheKey)
  if (cached && (bypassCache || cached.expiresAt <= now)) {
    resolvedUpstreamNameCache.delete(cacheKey)
  } else if (cached) {
    try {
      const runGit = (args: string[]): Promise<{ stdout: string }> =>
        gitExecFileAsync(args, gitReadOptionsForWorktree(worktreePath, options))
      const [status, isFormerName] = await Promise.all([
        getGitUpstreamStatusForUpstreamName(runGit, cached.upstream),
        // Another branch can take the old name or its upstream while this entry is cached.
        cached.upstreamIsFormerBranchName === true &&
          isOnlyBranchForFormerName(runGit, branchName, cached.upstream.branchName)
      ])
      return {
        status: isFormerName ? { ...status, upstreamIsFormerBranchName: true } : status,
        probedSameNameOriginRef: false
      }
    } catch (error) {
      // Aborts prove nothing about ref state; retain the warm name cache.
      if (options.signal?.aborted) {
        throw error
      }
      // Re-resolve after an inconclusive cached-ref probe.
      resolvedUpstreamNameCache.delete(cacheKey)
    }
  }
  const result = await probeEffectiveUpstreamStatus(worktreePath, branchName, options)
  // A Fetch during the probe bumps the generation; its refs may resolve a different name.
  if (
    result.upstream &&
    getEffectiveUpstreamStatusWriteGeneration(cacheKey, repoKey) === writeGeneration
  ) {
    resolvedUpstreamNameCache.set(cacheKey, {
      upstream: result.upstream,
      upstreamIsFormerBranchName: result.status.upstreamIsFormerBranchName,
      expiresAt: Date.now() + RESOLVED_UPSTREAM_NAME_CACHE_TTL_MS
    })
    while (resolvedUpstreamNameCache.size > MAX_EFFECTIVE_UPSTREAM_NEGATIVE_CACHE_ENTRIES) {
      const oldest = resolvedUpstreamNameCache.keys().next()
      if (oldest.done) {
        break
      }
      resolvedUpstreamNameCache.delete(oldest.value)
    }
  }
  return result
}

/** Reuses the answer cached by the status poll; a push must call tracksFormerBranchName instead. */
export async function readTracksFormerBranchName(
  runGit: GitCommandRunner,
  worktreePath: string,
  branchName: string,
  upstream: EffectiveGitUpstream,
  options: GitRuntimeOptions = {}
): Promise<boolean> {
  const cached = resolvedUpstreamNameCache.get(
    getEffectiveUpstreamStatusCacheKey(
      worktreePath,
      branchName,
      upstream.upstreamName,
      false,
      options
    )
  )
  if (
    !cached ||
    cached.expiresAt <= Date.now() ||
    cached.upstream.upstreamName !== upstream.upstreamName
  ) {
    return tracksFormerBranchName(runGit, branchName, upstream)
  }
  return (
    cached.upstreamIsFormerBranchName === true &&
    (await isOnlyBranchForFormerName(runGit, branchName, upstream.branchName))
  )
}

async function probeEffectiveUpstreamStatus(
  worktreePath: string,
  branchName: string,
  options: GitRuntimeOptions = {}
): Promise<{
  status: GitUpstreamStatus
  upstream: EffectiveGitUpstream | null
  probedSameNameOriginRef: boolean
}> {
  let probedSameNameOriginRef = false
  const runGit = (args: string[]): Promise<{ stdout: string }> =>
    gitExecFileAsync(args, gitReadOptionsForWorktree(worktreePath, options))
  const { status, upstream } = await resolveGitUpstreamStatus((args) => {
    if (args[0] === 'rev-parse' && args.includes(`refs/remotes/origin/${branchName}`)) {
      probedSameNameOriginRef = true
    }
    return runGit(args)
  })
  const isFormerName =
    upstream !== null && (await tracksFormerBranchName(runGit, branchName, upstream))
  return {
    status: isFormerName ? { ...status, upstreamIsFormerBranchName: true } : status,
    upstream,
    probedSameNameOriginRef
  }
}

export function shouldProbeEffectiveUpstreamStatus(
  branch: string | undefined,
  upstreamName: string | undefined
): boolean {
  const branchName = getShortBranchName(branch)
  if (!branchName) {
    return false
  }
  if (!upstreamName) {
    return true
  }
  // Git status prints remotes/origin/main when a local branch or tag is named origin/main.
  const parsed = splitRemoteBranchName(upstreamName.replace(/^remotes\//, ''))
  return parsed?.remoteName === 'origin' && parsed.branchName !== branchName
}
