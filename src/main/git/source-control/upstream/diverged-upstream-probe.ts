import * as path from 'node:path'
import { resolveWorktreeHostPath } from '../../../../shared/git/metadata/git-metadata-path'
import { analyzeExactDiffTwins } from '../../../../shared/git/branches/git-branch-exact-commit-diffs'
import type {
  DivergedUpstreamProbe,
  GitUpstreamDivergedProbeMode
} from '../../../../shared/git/remotes/git-upstream-status'
import type { GitAdmissionTier } from '../../../../shared/rpc-contract/source-control/git-admission-tier-params'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { isMaxBufferOverflowError } from '../../command-runner/process-capture/max-buffer-overflow'
import { routeLocalGitOptions } from '../../command-runner/host-routing/local-git-runtime-route'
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

export type UpstreamGitExecOptions = {
  wslDistro?: string
  admissionTier?: GitAdmissionTier
  divergedProbeMode?: GitUpstreamDivergedProbeMode
}

export function toUpstreamGitExecOptions(
  cwd: string,
  options: UpstreamGitExecOptions = {}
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

export function invalidateDivergedUpstreamProbes(): void {
  divergedProbeEpoch += 1
  divergedUpstreamProbes.clear()
}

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
  options: UpstreamGitExecOptions
): Promise<{ headOid: string; upstreamOid: string } | null> {
  try {
    const { stdout } = await gitExecFileAsync(
      ['rev-parse', 'HEAD^{commit}', `${upstreamName}^{commit}`],
      toUpstreamGitExecOptions(worktreePath, options)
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
  options: UpstreamGitExecOptions,
  onExactDiffRead?: () => void
): Promise<DivergedUpstreamProbe> {
  const baseExecOptions = toUpstreamGitExecOptions(worktreePath, options)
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
      upstreamOid
    )
    return {
      behindCommitsArePatchEquivalent: rightCommitsHaveExactLeftTwins,
      ...(leftHasPatchIdCollision ? { hasPatchIdCollision: true } : {}),
      headOid,
      upstreamOid
    }
  } catch (error) {
    // Overflow is deterministic for this commit pair; memoize false instead of re-overflowing every poll.
    if (isMaxBufferOverflowError(error)) {
      return {
        behindCommitsArePatchEquivalent: false,
        // A truncated cherry walk cannot certify either tip for a later Pull.
        ...(ranExactDiffRead ? { hasPatchIdCollision: true, headOid, upstreamOid } : {})
      }
    }
    throw error
  }
}

export async function hasCurrentCollisionFreeProbe(
  worktreePath: string,
  options: UpstreamGitExecOptions,
  headOid: string,
  upstreamOid: string
): Promise<boolean> {
  const routed = routeLocalGitOptions({ ...options, cwd: worktreePath })
  const scope = await readDivergedProbeScopeBounded(worktreePath, routed)
  if (scope === null) {
    return false
  }
  const entry = divergedUpstreamProbes.get(JSON.stringify([scope, headOid, upstreamOid]))
  return (
    !!entry &&
    Date.now() - entry.storedAtMs < DIVERGED_PROBE_MAX_AGE_MS &&
    entry.probe.headOid === headOid &&
    entry.probe.upstreamOid === upstreamOid &&
    !entry.probe.hasPatchIdCollision
  )
}

export async function probeDivergedUpstream(
  worktreePath: string,
  upstreamName: string,
  options: UpstreamGitExecOptions = {}
): Promise<DivergedUpstreamProbe> {
  const probeMode = options.divergedProbeMode ?? 'exact'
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
      return probeMode === 'fast' ? {} : { behindCommitsArePatchEquivalent: false }
    }
    if (probeMode === 'fast') {
      if (scope !== null) {
        const cacheKey = JSON.stringify([scope, tips.headOid, tips.upstreamOid])
        const existing = divergedUpstreamProbes.get(cacheKey)
        if (existing && Date.now() - existing.storedAtMs < DIVERGED_PROBE_MAX_AGE_MS) {
          divergedUpstreamProbes.delete(cacheKey)
          divergedUpstreamProbes.set(cacheKey, existing)
          return existing.probe
        }
        if (existing) {
          divergedUpstreamProbes.delete(cacheKey)
        }
      }
      // Automatic refresh reuses exact-verified cache hits and defers patch-id/diff walks to explicit actions.
      return { headOid: tips.headOid, upstreamOid: tips.upstreamOid }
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
    if (probeMode === 'fast') {
      return {}
    }
    // Transient errors stay uncached; if a patch-id match was already seen, keep Sync from running pull --rebase.
    return {
      behindCommitsArePatchEquivalent: false,
      ...(sawPatchIdMatch ? { hasPatchIdCollision: true } : {})
    }
  }
}
