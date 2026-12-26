import { isShowRefNoMatchError } from '../../../../shared/git/refs/git-show-ref-no-match'
import { isSafeGitRefName } from '../../../../shared/git/status/git-status-upstream-ref'
import { resolveConfiguredRemoteBranchName } from '../snapshot/branch-ref-snapshot-data'
import { foldGitRefNameCase } from './branch-namespace-conflict'
import {
  probeFirstExactRef,
  probeFirstExactRefBatched,
  type ExactRefProbeExec,
  type ExactRefProbeExecOptions,
  type ExactRefProbeStdinExec
} from './exact-ref-probe'

export type BranchRefsInspection = {
  exactPresent: boolean
  namespaceConflict: boolean
  ancestorBlocker: string | null
  remoteDescendantConflict: boolean
}

function runGit(
  exec: ExactRefProbeExec,
  args: string[],
  options: ExactRefProbeExecOptions
): Promise<{ stdout: string }> {
  return options.maxBuffer === undefined && options.timeoutMs === undefined
    ? exec(args)
    : exec(args, options)
}

export function canQueryRemoteBranchName(branchName: string): boolean {
  // Validate before interpolation to reject glob/control/refspec syntax while allowing slashes.
  return !branchName.startsWith('-') && isSafeGitRefName(`refs/heads/${branchName}`)
}

export async function probeLocalBranchRef(
  exec: ExactRefProbeExec,
  ref: string,
  options: ExactRefProbeExecOptions
): Promise<'present' | 'absent' | 'unknown'> {
  try {
    // Quiet absence avoids retrying the WSL probe through a login shell.
    const { stdout } = await runGit(exec, ['rev-parse', '--verify', '--quiet', ref], options)
    return stdout.trim().length > 0 ? 'present' : 'unknown'
  } catch (error) {
    return isShowRefNoMatchError(error) ? 'absent' : 'unknown'
  }
}

export async function readRemoteNames(
  exec: ExactRefProbeExec,
  options: ExactRefProbeExecOptions
): Promise<string[] | null> {
  try {
    const { stdout } = await runGit(exec, ['remote'], options)
    return stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .sort((a, b) => b.length - a.length)
  } catch {
    return null
  }
}

export async function listRemoteNamesViaExec(
  exec: ExactRefProbeExec,
  options: ExactRefProbeExecOptions
): Promise<string[]> {
  return (await readRemoteNames(exec, options)) ?? []
}

export async function inspectBranchRefs(
  exec: ExactRefProbeExec,
  branchName: string,
  remoteBranchNames: readonly string[],
  remoteNames: readonly string[],
  remoteConflictRefs: readonly string[],
  options: ExactRefProbeExecOptions
): Promise<BranchRefsInspection> {
  const ref = `refs/heads/${branchName}`
  // Git's case-insensitive patterns miss Unicode aliases accepted by ref filesystems.
  // A remote `foo/bar` rejects a pushed `foo`, so remote descendants are listed too.
  const { stdout } = await runGit(
    exec,
    [
      'for-each-ref',
      '--format=%(refname)',
      'refs/heads/',
      ...remoteConflictRefs.map((remoteRef) => `${remoteRef}/`)
    ],
    options
  )
  const foldedRef = foldGitRefNameCase(ref)
  let exactPresent = false
  let namespaceConflict = false
  let ancestorBlocker: string | null = null
  let remoteDescendantConflict = false
  for (const existingRef of stdout.split(/\r?\n/).filter(Boolean)) {
    if (existingRef.startsWith('refs/remotes/')) {
      // Overlapping remote names can list another remote's branch; resolve before matching.
      const remoteBranch = resolveConfiguredRemoteBranchName(existingRef, remoteNames)
      remoteDescendantConflict ||= remoteBranchNames.some((name) =>
        remoteBranch?.startsWith(`${name}/`)
      )
      continue
    }
    if (!existingRef.startsWith('refs/heads/') || !isSafeGitRefName(existingRef)) {
      throw new Error('Cannot verify branch-name case conflicts.')
    }
    if (existingRef === ref) {
      exactPresent = true
      continue
    }
    const foldedExistingRef = foldGitRefNameCase(existingRef)
    if (foldedRef.startsWith(`${foldedExistingRef}/`)) {
      ancestorBlocker ??= existingRef
      continue
    }
    if (foldedExistingRef === foldedRef || foldedExistingRef.startsWith(`${foldedRef}/`)) {
      namespaceConflict = true
    }
  }
  return { exactPresent, namespaceConflict, ancestorBlocker, remoteDescendantConflict }
}

/** Batch remote probes; use per-ref lookups only when stdin is unavailable or the batch is undecided. */
export async function probeFirstRemoteConflictRef(
  exec: ExactRefProbeExec,
  batchedExec: ExactRefProbeStdinExec | undefined,
  candidateRefs: readonly string[],
  probeOptions: ExactRefProbeExecOptions
): Promise<{ foundRef: string | null; unknown: boolean }> {
  if (batchedExec) {
    const batched = await probeFirstExactRefBatched(batchedExec, candidateRefs, probeOptions)
    if (!batched.unknown) {
      return { foundRef: batched.foundRef, unknown: false }
    }
  }
  return probeFirstExactRef(exec, candidateRefs, probeOptions)
}
