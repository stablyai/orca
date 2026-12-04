import type { GitUpstreamStatus } from '../../../../shared/git/status/git-status-types'
import type { GitPushTarget } from '../../../../shared/worktree/types'
import {
  type DivergedUpstreamProbe,
  parseDivergedUpstreamProbe
} from '../../../../shared/git/remotes/git-upstream-status'
import {
  isNoUpstreamError,
  normalizeGitErrorMessage
} from '../../../../shared/git/remotes/git-remote-error'
import { getEffectiveGitUpstreamStatus } from '../../../../shared/git/remotes/git-effective-upstream'
import { getPublishTargetStatus } from '../../../../shared/git/remotes/git-publish-target-status'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { validateGitPushTarget } from '../../remotes/push-target-validation'
import {
  type CommitPairStore,
  readCommitPairScope,
  rememberCommitPair
} from '../comparisons/commit-pair-cache'
import { nativeAndWslGitUpstreamStatusReadOwner } from './git-upstream-status-read-owner'
import type { GitAdmissionTier } from '../../../../shared/rpc-contract/source-control/git-admission-tier-params'

type GitExecOptions = {
  wslDistro?: string
  admissionTier?: GitAdmissionTier
}

export function invalidateGitUpstreamStatusReads(): void {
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

// Patch equivalence depends only on the two tips, so status polls reuse one walk until either moves.
const divergedUpstreamProbes: CommitPairStore<DivergedUpstreamProbe> = new Map()
const COMMIT_OID_PATTERN = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/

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
  symmetricRange: string,
  options: GitExecOptions
): Promise<DivergedUpstreamProbe> {
  const { stdout } = await gitExecFileAsync(
    [
      'log',
      '--no-show-signature',
      '--no-color',
      // Topo order lists the upstream tip first, giving its OID without another process.
      '--format=%m %H',
      '--topo-order',
      '--cherry-mark',
      '--right-only',
      symmetricRange,
      '--'
    ],
    gitExecOptions(worktreePath, options)
  )
  return parseDivergedUpstreamProbe(stdout)
}

async function probeDivergedUpstream(
  worktreePath: string,
  upstreamName: string,
  options: GitExecOptions = {}
): Promise<DivergedUpstreamProbe> {
  try {
    // Per worktree: its attributes and config can steer patch ids.
    const readScope = async (): Promise<string | null> => {
      const scope = await readCommitPairScope(worktreePath, options)
      return scope === null
        ? null
        : JSON.stringify([options.wslDistro ?? null, worktreePath, scope])
    }
    const scope = await readScope()
    const tips =
      scope === null ? null : await readDivergedTipOids(worktreePath, upstreamName, options)
    if (!tips) {
      return await walkDivergedUpstream(worktreePath, `HEAD...${upstreamName}`, options)
    }
    // Walk the resolved OIDs so a ref moving mid-probe cannot file its answer under the old tips.
    return await rememberCommitPair(
      divergedUpstreamProbes,
      scope,
      readScope,
      tips.headOid,
      tips.upstreamOid,
      () => walkDivergedUpstream(worktreePath, `${tips.headOid}...${tips.upstreamOid}`, options)
    )
  } catch {
    // Failed patch-equivalence probes retain the conservative pull-first behavior.
    return { behindCommitsArePatchEquivalent: false }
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
