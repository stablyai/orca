import { isShowRefNoMatchError } from '../../../../shared/git/refs/git-show-ref-no-match'
import { isSafeGitRefName } from '../../../../shared/git/status/git-status-upstream-ref'
import { resolveConfiguredRemoteBranchName } from '../snapshot/branch-ref-snapshot-data'
import {
  probeAnyExactRef,
  probeAnyExactRefBatched,
  type ExactRefProbeExec,
  type ExactRefProbeExecOptions,
  type ExactRefProbeStdinExec
} from './exact-ref-probe'

export type LocalRefsInspection = {
  exactPresent: boolean
  namespaceConflict: boolean
  ancestorBlocker: string | null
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

export function foldGitRefNameCase(name: string): string {
  return name.normalize('NFD').toLowerCase().toUpperCase().normalize('NFD')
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

export async function inspectLocalBranchRefs(
  exec: ExactRefProbeExec,
  ref: string,
  options: ExactRefProbeExecOptions
): Promise<LocalRefsInspection> {
  // Git's case-insensitive patterns miss Unicode aliases accepted by ref filesystems.
  const { stdout } = await runGit(
    exec,
    ['for-each-ref', '--format=%(refname)', 'refs/heads/'],
    options
  )
  const foldedRef = foldGitRefNameCase(ref)
  let exactPresent = false
  let namespaceConflict = false
  let ancestorBlocker: string | null = null
  for (const existingRef of stdout.split(/\r?\n/).filter(Boolean)) {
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
  return { exactPresent, namespaceConflict, ancestorBlocker }
}

function isAllowedRemoteBaseRef(refName: string, allowedBaseRef: string | undefined): boolean {
  if (!allowedBaseRef) {
    return false
  }
  const normalizedAllowedRef = allowedBaseRef.startsWith('refs/remotes/')
    ? allowedBaseRef
    : `refs/remotes/${allowedBaseRef}`
  return refName === normalizedAllowedRef
}

export function buildRemoteBranchConflictRefs(
  remoteNames: readonly string[],
  branchName: string,
  allowedBaseRef: string | undefined
): string[] {
  const refs = new Set<string>()
  for (const remoteName of remoteNames) {
    const ref = `refs/remotes/${remoteName}/${branchName}`
    if (!isSafeGitRefName(ref)) {
      continue
    }
    // Matching the checkout base is allowed even when multiple remotes carry the same branch.
    if (
      isAllowedRemoteBaseRef(ref, allowedBaseRef) &&
      resolveConfiguredRemoteBranchName(ref, remoteNames) === branchName
    ) {
      return []
    }
    // Prefer the longest configured remote prefix when names overlap.
    if (
      !isAllowedRemoteBaseRef(ref, allowedBaseRef) &&
      resolveConfiguredRemoteBranchName(ref, remoteNames) === branchName
    ) {
      refs.add(ref)
    }
  }
  return [...refs]
}

/** Batch remote probes; use per-ref lookups only when stdin is unavailable or the batch is undecided. */
export async function probeAnyRemoteConflictRef(
  exec: ExactRefProbeExec,
  batchedExec: ExactRefProbeStdinExec | undefined,
  candidateRefs: readonly string[],
  probeOptions: ExactRefProbeExecOptions
): Promise<{ found: boolean; unknown: boolean }> {
  if (batchedExec) {
    const batched = await probeAnyExactRefBatched(batchedExec, candidateRefs, probeOptions)
    if (!batched.unknown) {
      return { found: batched.found, unknown: false }
    }
  }
  return probeAnyExactRef(exec, candidateRefs, probeOptions)
}
