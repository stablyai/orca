import type { GitUpstreamStatus } from '../../../../shared/git/status/git-status-types'
import {
  getEffectiveGitUpstreamStatus,
  getGitUpstreamStatusForUpstreamName,
  getNoGitUpstreamStatus
} from '../../../../shared/git/remotes/git-effective-upstream'
import { tracksOwnBranchOutsideOrigin } from '../../../../shared/git/remotes/git-branch-tracked-remote'
import { splitRemoteBranchName } from '../../../../shared/git/remotes/git-remote-branch-name'
import { createGitConfigSnapshotRunner } from '../../../../shared/git/commands/git-config-snapshot-runner'

import {
  type GitRuntimeOptions,
  gitReadOptionsForWorktree
} from '../../command-runner/git-runtime-options'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import {
  MAX_EFFECTIVE_UPSTREAM_NEGATIVE_CACHE_ENTRIES,
  effectiveUpstreamStatusInFlight,
  getEffectiveUpstreamStatusWriteGeneration,
  readCachedEffectiveUpstreamStatus,
  registerEffectiveUpstreamStatusRepoKey,
  rememberEffectiveUpstreamStatus,
  resolveEffectiveUpstreamRepoKey,
  trimEffectiveUpstreamStatusGeneration
} from './effective-upstream-status-cache'
import {
  RESOLVED_UPSTREAM_NAME_CACHE_TTL_MS,
  resolvedUpstreamNameCache
} from './resolved-upstream-name-cache'

type EffectiveUpstreamProbeResult = {
  status: GitUpstreamStatus
  canCacheNoUpstream: boolean
}

export function getShortBranchName(branch: string | undefined): string | null {
  const prefix = 'refs/heads/'
  return branch?.startsWith(prefix) ? branch.slice(prefix.length) : null
}

export async function readOrProbeEffectiveUpstreamStatus(
  cacheKey: string,
  worktreePath: string,
  branchName: string,
  goneUpstreamName: string | undefined,
  options: GitRuntimeOptions = {},
  bypassCache = false
): Promise<GitUpstreamStatus> {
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
    goneUpstreamName,
    writeGeneration,
    repoKey,
    options,
    bypassCache
  ).then((result) => {
    rememberEffectiveUpstreamStatus(
      cacheKey,
      result.status,
      Date.now(),
      result.canCacheNoUpstream,
      goneUpstreamName !== undefined,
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
  goneUpstreamName: string | undefined,
  writeGeneration: number,
  repoKey: string | null,
  options: GitRuntimeOptions = {},
  bypassCache = false
): Promise<EffectiveUpstreamProbeResult> {
  const now = Date.now()
  const cached = resolvedUpstreamNameCache.get(cacheKey)
  if (cached && (bypassCache || cached.expiresAt <= now)) {
    resolvedUpstreamNameCache.delete(cacheKey)
  } else if (cached) {
    try {
      const status = await getGitUpstreamStatusForUpstreamName(
        (args) => gitExecFileAsync(args, gitReadOptionsForWorktree(worktreePath, options)),
        cached.upstreamName
      )
      return { status, canCacheNoUpstream: false }
    } catch (error) {
      // Aborts prove nothing about ref state; retain the warm name cache.
      if (options.signal?.aborted) {
        throw error
      }
      // Re-resolve after an inconclusive cached-ref probe.
      resolvedUpstreamNameCache.delete(cacheKey)
    }
  }
  // A gone upstream that status alone answers needs only the push config, not a walk over other refs.
  const result =
    goneUpstreamName !== undefined && !upstreamNeedsEffectiveProbe(branchName, goneUpstreamName)
      ? await probeGoneUpstream(worktreePath, branchName, goneUpstreamName, options)
      : await probeEffectiveUpstreamStatus(worktreePath, branchName, options)
  // A Fetch during the probe bumps the generation; its refs may resolve a different name.
  if (
    result.status.hasUpstream &&
    result.status.upstreamName &&
    getEffectiveUpstreamStatusWriteGeneration(cacheKey, repoKey) === writeGeneration
  ) {
    resolvedUpstreamNameCache.set(cacheKey, {
      upstreamName: result.status.upstreamName,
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

async function probeEffectiveUpstreamStatus(
  worktreePath: string,
  branchName: string,
  options: GitRuntimeOptions = {}
): Promise<EffectiveUpstreamProbeResult> {
  let probedSameNameOriginRef = false
  const status = await getEffectiveGitUpstreamStatus((args) => {
    if (args[0] === 'rev-parse' && args.includes(`refs/remotes/origin/${branchName}`)) {
      probedSameNameOriginRef = true
    }
    return gitExecFileAsync(args, gitReadOptionsForWorktree(worktreePath, options))
  })
  return { status, canCacheNoUpstream: probedSameNameOriginRef }
}

// Status saw the tracked ref missing; unless it was only the base, no other ref is followed and push config is left to read.
async function probeGoneUpstream(
  worktreePath: string,
  branchName: string,
  goneUpstreamName: string,
  options: GitRuntimeOptions
): Promise<EffectiveUpstreamProbeResult> {
  const runGit = createGitConfigSnapshotRunner((args) =>
    gitExecFileAsync(args, gitReadOptionsForWorktree(worktreePath, options))
  )
  if (
    goneUpstreamName !== `origin/${branchName}` &&
    !(await tracksOwnBranchOutsideOrigin(runGit, branchName))
  ) {
    return probeEffectiveUpstreamStatus(worktreePath, branchName, options)
  }
  return {
    status: await getNoGitUpstreamStatus(runGit, branchName),
    canCacheNoUpstream: true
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
  return upstreamNeedsEffectiveProbe(branchName, upstreamName)
}

function upstreamNeedsEffectiveProbe(
  branchName: string,
  upstreamName: string | undefined
): boolean {
  if (!upstreamName) {
    return true
  }
  // Git status prints remotes/origin/main when a local branch or tag is named origin/main.
  const parsed = splitRemoteBranchName(upstreamName.replace(/^remotes\//, ''))
  return parsed?.remoteName === 'origin' && parsed.branchName !== branchName
}
