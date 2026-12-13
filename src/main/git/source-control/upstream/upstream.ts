import * as path from 'node:path'
import type { GitUpstreamStatus } from '../../../../shared/git/status/git-status-types'
import type { GitPushTarget } from '../../../../shared/worktree/types'
import { resolveWorktreeHostPath } from '../../../../shared/git/metadata/git-metadata-path'
import { analyzeExactDiffTwins } from '../../../../shared/git/branches/git-branch-exact-commit-diffs'
import type { DivergedUpstreamProbe } from '../../../../shared/git/remotes/git-upstream-status'
import {
  isNoUpstreamError,
  normalizeGitErrorMessage
} from '../../../../shared/git/remotes/git-remote-error'
import { getEffectiveGitUpstreamStatus } from '../../../../shared/git/remotes/git-effective-upstream'
import { getPublishTargetStatus } from '../../../../shared/git/remotes/git-publish-target-status'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { isMaxBufferOverflowError } from '../../command-runner/process-capture/max-buffer-overflow'
import { routeLocalGitOptions } from '../../command-runner/host-routing/local-git-runtime-route'
import { validateGitPushTarget } from '../../remotes/push-target-validation'
import {
  type CommitPairStore,
  readCommitPairScope,
  rememberCommitPair
} from '../comparisons/commit-pair-cache'
import {
  canProveUnchangedByStamp,
  readFileStampComponent
} from '../input-stamps/worktree-diff-stamp'
import { resolveGitCommonDir, resolveGitDir } from '../resolve-git-dir'
import { nativeAndWslGitUpstreamStatusReadOwner } from './git-upstream-status-read-owner'
import type { GitAdmissionTier } from '../../../../shared/rpc-contract/source-control/git-admission-tier-params'

type GitExecOptions = {
  wslDistro?: string
  admissionTier?: GitAdmissionTier
}

export function invalidateGitUpstreamStatusReads(): void {
  divergedProbeEpoch += 1
  divergedUpstreamProbes.clear()
  nativeAndWslGitUpstreamStatusReadOwner.invalidate()
}

function gitExecOptions(
  cwd: string,
  options: GitExecOptions = {}
): { cwd: string; wslDistro?: string; admissionTier?: GitAdmissionTier } {
  return {
    cwd,
    ...(options.wslDistro ? { wslDistro: options.wslDistro } : {}),
    ...(options.admissionTier ? { admissionTier: options.admissionTier } : {})
  }
}

type CachedDivergedUpstreamProbe = {
  probe: DivergedUpstreamProbe
  storedAtMs: number
}

// Patch equivalence depends on the two tips plus diff config/attributes; bound reuse for global/nested attributes drift.
const DIVERGED_PROBE_MAX_AGE_MS = 5 * 60_000
// Bound cache-scope metadata stats so a stalled FS falls through to the bounded Git walk.
const DIVERGED_PROBE_SCOPE_TIMEOUT_MS = 2_000
let divergedProbeEpoch = 0
const divergedUpstreamProbes: CommitPairStore<CachedDivergedUpstreamProbe> = new Map()
const COMMIT_OID_PATTERN = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/

async function readDivergedProbeScope(
  worktreePath: string,
  options: { wslDistro?: string }
): Promise<string | null> {
  if (process.env.GIT_ATTR_SOURCE) {
    return null
  }
  const epoch = divergedProbeEpoch
  const capturedAtMs = Date.now()
  try {
    const pairScope = await readCommitPairScope(worktreePath, options)
    if (pairScope === null) {
      return null
    }
    const hostWorktreePath = resolveWorktreeHostPath(worktreePath, options)
    if (!hostWorktreePath) {
      return null
    }
    const gitDir = await resolveGitDir(hostWorktreePath, options)
    const commonDir = await resolveGitCommonDir(gitDir)
    const components = await Promise.all([
      readFileStampComponent(path.join(commonDir, 'config')),
      readFileStampComponent(path.join(gitDir, 'config.worktree')),
      readFileStampComponent(path.join(commonDir, 'info', 'attributes')),
      readFileStampComponent(path.join(hostWorktreePath, '.gitattributes'))
    ])
    if (epoch !== divergedProbeEpoch) {
      return null
    }
    const value = JSON.stringify([
      epoch,
      options.wslDistro ?? null,
      worktreePath,
      pairScope,
      ...components.map((component) => component.text)
    ])
    const newestTimestampMs = Math.max(...components.map((component) => component.timestampMs))
    return canProveUnchangedByStamp({ value, newestTimestampMs, capturedAtMs }) ? value : null
  } catch {
    return null
  }
}

async function readDivergedProbeScopeBounded(
  worktreePath: string,
  options: { wslDistro?: string }
): Promise<string | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      readDivergedProbeScope(worktreePath, options),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), DIVERGED_PROBE_SCOPE_TIMEOUT_MS)
        timer.unref?.()
      })
    ])
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer)
    }
  }
}

async function readDivergedTipOids(
  worktreePath: string,
  upstreamName: string,
  options: GitExecOptions
): Promise<{ headOid: string; upstreamOid: string } | null> {
  try {
    const { stdout } = await gitExecFileAsync(
      ['rev-parse', 'HEAD^{commit}', `${upstreamName}^{commit}`],
      gitExecOptions(worktreePath, options)
    )
    const [headOid = '', upstreamOid = '', ...rest] = stdout.trim().split(/\s+/)
    return rest.length === 0 &&
      COMMIT_OID_PATTERN.test(headOid) &&
      COMMIT_OID_PATTERN.test(upstreamOid)
      ? { headOid, upstreamOid }
      : null
  } catch {
    return null
  }
}

async function walkDivergedUpstream(
  worktreePath: string,
  headOid: string,
  upstreamOid: string,
  options: GitExecOptions,
  onExactDiffRead?: () => void
): Promise<DivergedUpstreamProbe> {
  const baseExecOptions = gitExecOptions(worktreePath, options)
  let ranExactDiffRead = false
  try {
    const { rightCommitsHaveExactLeftTwins, leftHasPatchIdCollision } = await analyzeExactDiffTwins(
      (argv, execOptions) => {
        if (argv[0] === 'log') {
          ranExactDiffRead = true
          onExactDiffRead?.()
        }
        return gitExecFileAsync(argv, {
          ...baseExecOptions,
          ...(execOptions?.stdin !== undefined ? { stdin: execOptions.stdin } : {}),
          ...(execOptions?.encoding ? { encoding: execOptions.encoding } : {})
        })
      },
      headOid,
      upstreamOid,
      { skipMerges: false, swallowErrors: false, checkLeftCollision: true }
    )
    return {
      behindCommitsArePatchEquivalent: rightCommitsHaveExactLeftTwins,
      ...(leftHasPatchIdCollision ? { hasPatchIdCollision: true } : {}),
      upstreamOid
    }
  } catch (error) {
    // Overflow is deterministic for this commit pair; memoize false instead of re-overflowing every poll.
    if (isMaxBufferOverflowError(error)) {
      return {
        behindCommitsArePatchEquivalent: false,
        ...(ranExactDiffRead ? { hasPatchIdCollision: true } : {}),
        upstreamOid
      }
    }
    throw error
  }
}

async function probeDivergedUpstream(
  worktreePath: string,
  upstreamName: string,
  options: GitExecOptions = {}
): Promise<DivergedUpstreamProbe> {
  let sawPatchIdMatch = false
  const markPatchIdMatch = (): void => {
    sawPatchIdMatch = true
  }
  try {
    const routed = routeLocalGitOptions({ ...options, cwd: worktreePath })
    const scopeOptions = routed.wslDistro ? { wslDistro: routed.wslDistro } : {}
    const readScope = (): Promise<string | null> =>
      readDivergedProbeScopeBounded(worktreePath, scopeOptions)
    const [scope, tips] = await Promise.all([
      readScope(),
      readDivergedTipOids(worktreePath, upstreamName, options)
    ])
    if (!tips) {
      return { behindCommitsArePatchEquivalent: false }
    }
    if (scope === null) {
      return await walkDivergedUpstream(
        worktreePath,
        tips.headOid,
        tips.upstreamOid,
        options,
        markPatchIdMatch
      )
    }
    const cacheKey = JSON.stringify([scope, tips.headOid, tips.upstreamOid])
    const existing = divergedUpstreamProbes.get(cacheKey)
    if (existing && Date.now() - existing.storedAtMs >= DIVERGED_PROBE_MAX_AGE_MS) {
      divergedUpstreamProbes.delete(cacheKey)
    }
    // Walk the resolved OIDs so a ref moving mid-probe cannot file its answer under the old tips.
    const entry = await rememberCommitPair(
      divergedUpstreamProbes,
      scope,
      readScope,
      tips.headOid,
      tips.upstreamOid,
      async () => ({
        probe: await walkDivergedUpstream(
          worktreePath,
          tips.headOid,
          tips.upstreamOid,
          options,
          markPatchIdMatch
        ),
        storedAtMs: Date.now()
      })
    )
    return entry.probe
  } catch {
    // Transient errors stay uncached; if a patch-id match was already seen, keep Sync from running pull --rebase.
    return {
      behindCommitsArePatchEquivalent: false,
      ...(sawPatchIdMatch ? { hasPatchIdCollision: true } : {})
    }
  }
}

async function readUpstreamStatus(
  worktreePath: string,
  pushTarget?: GitPushTarget,
  options: GitExecOptions = {}
): Promise<GitUpstreamStatus> {
  try {
    if (pushTarget) {
      const target = await validateGitPushTarget(worktreePath, pushTarget, options)
      return await getPublishTargetStatus(
        (args) => gitExecFileAsync(args, gitExecOptions(worktreePath, options)),
        target,
        (upstreamName) => probeDivergedUpstream(worktreePath, upstreamName, options)
      )
    }
    return await getEffectiveGitUpstreamStatus(
      (args) => gitExecFileAsync(args, gitExecOptions(worktreePath, options)),
      (upstreamName) => probeDivergedUpstream(worktreePath, upstreamName, options)
    )
  } catch (error) {
    // Suppress only proven no-upstream errors; auth, corruption and unavailable repos must surface.
    if (isNoUpstreamError(error)) {
      return {
        hasUpstream: false,
        ahead: 0,
        behind: 0
      }
    }
    // Normalize before IPC so renderer errors omit subprocess preambles and local paths.
    throw new Error(normalizeGitErrorMessage(error, 'upstream'))
  }
}

export function getUpstreamStatus(
  worktreePath: string,
  pushTarget?: GitPushTarget,
  options: GitExecOptions = {}
): Promise<GitUpstreamStatus> {
  const executionIdentity = options.wslDistro
    ? ({ kind: 'wsl', distro: options.wslDistro } as const)
    : ({ kind: 'native' } as const)
  return nativeAndWslGitUpstreamStatusReadOwner.read(
    executionIdentity,
    worktreePath,
    pushTarget,
    () => readUpstreamStatus(worktreePath, pushTarget, options)
  )
}
