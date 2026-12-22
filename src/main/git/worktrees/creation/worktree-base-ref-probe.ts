import type { GitAdmissionTier } from '../../../../shared/rpc-contract/source-control/git-admission-tier-params'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { isShowRefNoMatchError } from '../../../../shared/git/refs/git-show-ref-no-match'
import {
  hasCommitObjectViaGitExec,
  isFullGitObjectId
} from '../../refs/resolution/commit-object-ref'
import { isSafeGitRefName } from '../../../../shared/git/status/git-status-upstream-ref'
import {
  buildExactCommitRefForEachArgs,
  parseExactRefLine,
  resolveWorktreeAddBaseRef
} from '../../../../shared/worktree/base-refs/base-ref'
import type { VerifiedWorktreeBase } from '../worktree-operation-options'

type GitExecOptions = {
  wslDistro?: string
  admissionTier?: GitAdmissionTier
  canStart?: () => boolean
}

export type ExactCommitRefProbe =
  | { status: 'present'; oid: string }
  | { status: 'absent' }
  | { status: 'unknown' }

/** Exact namespace ref lookup that verifies the target peels to a commit without Git DWIM expansion. */
export async function probeExactCommitRef(
  runGit: (args: string[]) => Promise<{ stdout: string; stderr?: string }>,
  qualifiedRef: string
): Promise<ExactCommitRefProbe> {
  if (!isSafeGitRefName(qualifiedRef)) {
    return { status: 'unknown' }
  }
  try {
    const { stdout, stderr } = await runGit(buildExactCommitRefForEachArgs(qualifiedRef))
    const parsed = parseExactRefLine(stdout, qualifiedRef)
    if (parsed?.kind === 'commit') {
      return { status: 'present', oid: parsed.oid }
    }
    if (parsed?.kind === 'nested_tag') {
      // Git 2.25 reports `tag` in `*objecttype` for nested annotated tags; peel the captured tag OID directly.
      try {
        const peeled = await runGit(['rev-parse', '--verify', '--quiet', `${parsed.oid}^{commit}`])
        const peeledOid = peeled.stdout.trim()
        return peeledOid ? { status: 'present', oid: peeledOid } : { status: 'absent' }
      } catch (error) {
        const stderr =
          typeof error === 'object' && error !== null && 'stderr' in error
            ? String(error.stderr ?? '')
            : ''
        const nonCommitPeel =
          typeof error === 'object' &&
          error !== null &&
          'code' in error &&
          error.code === 1 &&
          stderr.includes('expected commit type')
        return isShowRefNoMatchError(error) || nonCommitPeel
          ? { status: 'absent' }
          : { status: 'unknown' }
      }
    }
    // `git for-each-ref` exits 0 with a broken-ref warning on an unreadable target ref; ignore unrelated sibling warnings or GIT_TRACE output.
    const targetRefBroken =
      stderr !== undefined &&
      stderr
        .split(/\r?\n/)
        .some((line) => line.includes('ignoring broken ref') && line.endsWith(` ${qualifiedRef}`))
    if (targetRefBroken) {
      return { status: 'unknown' }
    }
    // Distinguish a dangling symbolic ref (for-each-ref exits 0 with empty stdout/stderr) from a truly absent ref.
    if (stdout.trim().length === 0) {
      try {
        await runGit(['symbolic-ref', '--quiet', '--', qualifiedRef])
        return { status: 'unknown' }
      } catch (error) {
        return isShowRefNoMatchError(error) ? { status: 'absent' } : { status: 'unknown' }
      }
    }
    return { status: 'absent' }
  } catch {
    return { status: 'unknown' }
  }
}

/** Probe an exact commit ref locally, retrying once on transient execution errors. */
export async function probeLocalExactCommitRef(
  repoPath: string,
  qualifiedRef: string,
  options: GitExecOptions = {}
): Promise<ExactCommitRefProbe> {
  const runGit = (gitArgs: string[]) => gitExecFileAsync(gitArgs, { cwd: repoPath, ...options })
  const first = await probeExactCommitRef(runGit, qualifiedRef)
  if (first.status !== 'unknown') {
    return first
  }
  return probeExactCommitRef(runGit, qualifiedRef)
}

/** Return the probe's commit OID so callers need not resolve it again. */
export async function resolveWorktreeBaseCommitOid(
  repoPath: string,
  qualifiedRef: string,
  options: GitExecOptions = {}
): Promise<string | null> {
  if (qualifiedRef.startsWith('refs/') && isSafeGitRefName(qualifiedRef)) {
    const result = await probeExactCommitRef(
      (gitArgs) => gitExecFileAsync(gitArgs, { cwd: repoPath, ...options }),
      qualifiedRef
    )
    return result.status === 'present' ? result.oid : null
  }
  try {
    const { stdout } = await gitExecFileAsync(
      ['rev-parse', '--verify', '--quiet', `${qualifiedRef}^{commit}`],
      {
        cwd: repoPath,
        ...options
      }
    )
    const oid = stdout.trim()
    return oid.length > 0 ? oid : null
  } catch {
    return null
  }
}

/** Resolve the effective base ref and verified commit OID; honor literal full OIDs and exact tracking refs. */
export async function resolveEffectiveWorktreeBase(
  repoPath: string,
  baseBranch: string,
  remoteTrackingBase: { base: string; ref: string } | undefined,
  options: GitExecOptions = {}
): Promise<{ effectiveBase: string; effectiveBaseOid: string | null }> {
  const trimmed = baseBranch.trim()
  if (isFullGitObjectId(trimmed)) {
    const oid = await resolveWorktreeBaseCommitOid(repoPath, trimmed, options)
    return { effectiveBase: trimmed, effectiveBaseOid: oid }
  }
  if (
    remoteTrackingBase !== undefined &&
    (baseBranch === remoteTrackingBase.base || baseBranch === remoteTrackingBase.ref)
  ) {
    const probe = await probeLocalExactCommitRef(repoPath, remoteTrackingBase.ref, options)
    if (probe.status !== 'present') {
      throw new Error(`Base ref "${remoteTrackingBase.ref}" is not available.`)
    }
    return { effectiveBase: remoteTrackingBase.ref, effectiveBaseOid: probe.oid }
  }
  if (
    (baseBranch.startsWith('refs/heads/') || baseBranch.startsWith('refs/remotes/')) &&
    isSafeGitRefName(baseBranch)
  ) {
    const probe = await probeLocalExactCommitRef(repoPath, baseBranch, options)
    if (probe.status !== 'present') {
      throw new Error(`Base ref "${baseBranch}" is not available.`)
    }
    return { effectiveBase: baseBranch, effectiveBaseOid: probe.oid }
  }
  let effectiveBaseOid: string | null = null
  const effectiveBase = await resolveWorktreeAddBaseRef(baseBranch, async (qualifiedRef) => {
    if (!isSafeGitRefName(qualifiedRef)) {
      effectiveBaseOid = await resolveWorktreeBaseCommitOid(repoPath, qualifiedRef, options)
      return effectiveBaseOid !== null
    }
    // Retry transient object-read errors and fail closed instead of falling through to an unqualified tag.
    const probe = await probeLocalExactCommitRef(repoPath, qualifiedRef, options)
    if (probe.status === 'present') {
      effectiveBaseOid = probe.oid
      return true
    }
    if (probe.status === 'unknown') {
      throw new Error(`Could not verify base ref "${qualifiedRef}".`)
    }
    return false
  })
  return { effectiveBase, effectiveBaseOid }
}

/** Whether `git worktree add` could mistake an unresolved start point for a remote's branch. */
export function mayNameRemoteBranch(startPoint: string): boolean {
  return !startPoint.startsWith('-') && isSafeGitRefName(`refs/heads/${startPoint}`)
}

/** Peel with ^{commit} so an OID-named tag or a remote's branch cannot hijack `worktree add`. */
export function formatWorktreeStartPoint(effectiveBase: string, effectiveBaseOid?: string): string {
  if (effectiveBaseOid) {
    return `${effectiveBaseOid}^{commit}`
  }
  const trimmed = effectiveBase.trim()
  return mayNameRemoteBranch(trimmed) ? `${trimmed}^{commit}` : effectiveBase
}

export async function hasWorktreeBaseCommitRef(
  repoPath: string,
  qualifiedRef: string,
  options: GitExecOptions = {}
): Promise<boolean> {
  return (await resolveWorktreeBaseCommitOid(repoPath, qualifiedRef, options)) !== null
}

/** Compare resolved qualified refs so aliases such as main and refs/heads/main share one base. */
export function resolveLocalWorktreeBaseRef(
  repoPath: string,
  baseRef: string,
  options: GitExecOptions = {}
): Promise<string> {
  return resolveWorktreeAddBaseRef(baseRef, (qualifiedRef) =>
    hasWorktreeBaseCommitRef(repoPath, qualifiedRef, options)
  )
}

/** Creation and prefetch share this presence check so they agree on reusable local bases. */
export async function hasLocalWorktreeBaseRef(
  repoPath: string,
  baseRef: string,
  options: GitExecOptions = {}
): Promise<boolean> {
  return (await probeLocalWorktreeBaseRef(repoPath, baseRef, options)).usable
}

/** Like hasLocalWorktreeBaseRef, plus the exact ref and commit it verified so `addWorktree` can skip re-probing. */
export async function probeLocalWorktreeBaseRef(
  repoPath: string,
  baseRef: string,
  options: GitExecOptions = {}
): Promise<{ usable: boolean; verified?: VerifiedWorktreeBase }> {
  const execGit = (gitArgs: string[]) => gitExecFileAsync(gitArgs, { cwd: repoPath, ...options })
  if (isFullGitObjectId(baseRef)) {
    return { usable: await hasCommitObjectViaGitExec(execGit, baseRef) }
  }
  let verified: VerifiedWorktreeBase | undefined
  const refUsable = async (qualifiedRef: string): Promise<boolean> => {
    if (isSafeGitRefName(qualifiedRef)) {
      const probe = await probeLocalExactCommitRef(repoPath, qualifiedRef, options)
      if (probe.status === 'present') {
        verified = { baseBranch: baseRef, effectiveBase: qualifiedRef, effectiveBaseOid: probe.oid }
      }
      return probe.status !== 'absent'
    }
    return hasWorktreeBaseCommitRef(repoPath, qualifiedRef, options)
  }
  const resolvedBaseRef = await resolveWorktreeAddBaseRef(baseRef, refUsable)
  if (resolvedBaseRef !== baseRef) {
    return { usable: true, verified }
  }
  if (baseRef.startsWith('refs/')) {
    return { usable: await refUsable(baseRef), verified }
  }
  // Only non-literal revision expressions (e.g. HEAD~1) fall back to rev-parse; deleted literal branch names must not match tags or remote HEADs.
  if (!isSafeGitRefName(`refs/heads/${baseRef}`)) {
    return { usable: await hasWorktreeBaseCommitRef(repoPath, baseRef, options) }
  }
  return { usable: await hasCommitObjectViaGitExec(execGit, baseRef) }
}

/** Verify an exact local branch under `refs/heads/` and return its qualified ref; retry transient errors and throw if still unreadable. */
export async function resolveExactLocalBranchRef(
  repoPath: string,
  baseRef: string,
  options: GitExecOptions = {}
): Promise<string | null> {
  const qualifiedRef = baseRef.startsWith('refs/heads/')
    ? baseRef
    : baseRef.startsWith('refs/')
      ? null
      : `refs/heads/${baseRef}`
  if (!qualifiedRef || !isSafeGitRefName(qualifiedRef)) {
    return null
  }
  const probe = await probeLocalExactCommitRef(repoPath, qualifiedRef, options)
  if (probe.status === 'present') {
    return qualifiedRef
  }
  if (probe.status === 'unknown') {
    throw new Error(
      `Could not verify local base branch "${qualifiedRef}". Check your repository and try again.`
    )
  }
  return null
}

/** Check whether a remote-tracking candidate is still usable; never discard it on a transient probe error. */
export async function isTrackingCandidateFallbackUsable(
  repoPath: string,
  candidateBase: string,
  trackingRef: string,
  options: GitExecOptions = {}
): Promise<boolean> {
  try {
    if (await resolveExactLocalBranchRef(repoPath, candidateBase, options)) {
      return true
    }
  } catch {
    return true
  }
  const probe = await probeExactCommitRef(
    (gitArgs) => gitExecFileAsync(gitArgs, { cwd: repoPath, ...options }),
    trackingRef
  )
  return probe.status !== 'absent'
}

export type WorktreeBaseRefPresence = 'present' | 'absent' | 'unknown'

/** Exact ref probes preserve unknown on execution failure; inject the runner to support relay hosts too. */
export async function probeWorktreeBaseRefPresence(
  runGit: (args: string[]) => Promise<{ stdout: string }>,
  qualifiedRef: string
): Promise<WorktreeBaseRefPresence> {
  if (!isSafeGitRefName(qualifiedRef)) {
    return 'unknown'
  }
  try {
    await runGit(['show-ref', '--verify', '--quiet', '--', qualifiedRef])
    return 'present'
  } catch (error) {
    return isShowRefNoMatchError(error) ? 'absent' : 'unknown'
  }
}
