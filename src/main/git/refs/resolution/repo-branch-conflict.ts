import { resolveConfiguredRemoteBranchName } from '../snapshot/branch-ref-snapshot-data'
import { gitExecOptions, type LocalGitExecOptions } from './repo-default-base-ref'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { isSafeGitRefName } from '../../../../shared/git/status/git-status-upstream-ref'
import { isShowRefNoMatchError } from '../../../../shared/git/refs/git-show-ref-no-match'
import {
  BranchNamespaceConflictError,
  buildRemoteAncestorConflictRefs,
  buildRemoteBranchConflictRefs,
  flattenBlockedBranchSegment,
  foldGitRefNameCase,
  resolveBranchConflictOrFlatten
} from './branch-namespace-conflict'
import {
  probeFirstExactRef,
  probeFirstExactRefBatched,
  type ExactRefProbeExec,
  type ExactRefProbeExecOptions,
  type ExactRefProbeStdinExec
} from './exact-ref-probe'

export {
  BranchNamespaceConflictError,
  flattenBlockedBranchSegment,
  foldGitRefNameCase,
  resolveBranchConflictOrFlatten
}
export type BranchConflictKind = 'local' | 'remote'
/** Exact-name creates must refuse when a probe could not decide. */
export type StrictBranchConflictKind = BranchConflictKind | 'unknown'

function runGit(
  exec: ExactRefProbeExec,
  args: string[],
  options: ExactRefProbeExecOptions
): Promise<{ stdout: string }> {
  return options.maxBuffer === undefined && options.timeoutMs === undefined
    ? exec(args)
    : exec(args, options)
}

function canQueryRemoteBranchName(branchName: string): boolean {
  // Validate before interpolation to reject glob/control/refspec syntax while allowing slashes.
  return !branchName.startsWith('-') && isSafeGitRefName(`refs/heads/${branchName}`)
}

async function probeLocalBranchRef(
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

async function readRemoteNames(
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

async function getNamespaceConflictKind(
  exec: ExactRefProbeExec,
  branchName: string,
  remoteNames: readonly string[],
  remoteConflictRefs: readonly string[],
  options: ExactRefProbeExecOptions
): Promise<BranchConflictKind | null> {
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
  let hasRemoteDescendant = false
  for (const existingRef of stdout.split(/\r?\n/).filter(Boolean)) {
    if (existingRef.startsWith('refs/remotes/')) {
      // Overlapping remote names can list another remote's branch; resolve before matching.
      const remoteBranch = resolveConfiguredRemoteBranchName(existingRef, remoteNames)
      hasRemoteDescendant ||= remoteBranch?.startsWith(`${branchName}/`) === true
      continue
    }
    if (!existingRef.startsWith('refs/heads/') || !isSafeGitRefName(existingRef)) {
      throw new Error('Cannot verify branch-name case conflicts.')
    }
    const foldedExistingRef = foldGitRefNameCase(existingRef)
    if (foldedRef.startsWith(`${foldedExistingRef}/`)) {
      throw new BranchNamespaceConflictError(
        ref.slice('refs/heads/'.length),
        existingRef.slice('refs/heads/'.length),
        'local'
      )
    }
    if (foldedExistingRef === foldedRef || foldedExistingRef.startsWith(`${foldedRef}/`)) {
      return 'local'
    }
  }
  return hasRemoteDescendant ? 'remote' : null
}

/** Batch remote probes; use per-ref lookups only when stdin is unavailable or the batch is undecided. */
async function probeFirstRemoteConflictRef(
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

/** Run branch-conflict policy through the host that owns Git execution. */
export async function getBranchConflictKindViaExec(
  exec: ExactRefProbeExec,
  branchName: string,
  allowedBaseRef?: string,
  options: ExactRefProbeExecOptions = {},
  batchedExec?: ExactRefProbeStdinExec,
  allowLocalBranch?: () => Promise<boolean>
): Promise<BranchConflictKind | null> {
  if (!canQueryRemoteBranchName(branchName)) {
    return null
  }
  // Preserve host output/deadline limits; smaller implicit caps could hide conflicts.
  const probeOptions: ExactRefProbeExecOptions = options
  const localRef = `refs/heads/${branchName}`
  let presence = await probeLocalBranchRef(exec, localRef, probeOptions)
  if (allowLocalBranch && presence !== 'absent') {
    if (await allowLocalBranch()) {
      return null
    }
    // Adoption can span ref changes; preserve the fresh conflict check after it fails.
    presence = await probeLocalBranchRef(exec, localRef, probeOptions)
  }
  if (presence === 'present') {
    return 'local'
  }
  const remoteNames = (await readRemoteNames(exec, probeOptions)) ?? []
  const candidateRefs = buildRemoteBranchConflictRefs(remoteNames, branchName, allowedBaseRef)
  const remoteAncestorRefs = buildRemoteAncestorConflictRefs(remoteNames, branchName)
  const namespaceConflict = await getNamespaceConflictKind(
    exec,
    branchName,
    remoteNames,
    candidateRefs,
    probeOptions
  )
  if (namespaceConflict || (candidateRefs.length === 0 && remoteAncestorRefs.size === 0)) {
    return namespaceConflict
  }

  let foundRemoteRef: string | null = null
  try {
    const probe = await probeFirstRemoteConflictRef(
      exec,
      batchedExec,
      [...candidateRefs, ...remoteAncestorRefs.keys()],
      probeOptions
    )
    foundRemoteRef = probe.foundRef
  } catch {
    return null
  }
  if (foundRemoteRef === null) {
    return null
  }
  const blockingAncestor = remoteAncestorRefs.get(foundRemoteRef)
  if (blockingAncestor !== undefined) {
    throw new BranchNamespaceConflictError(branchName, blockingAncestor, 'remote')
  }
  return 'remote'
}

/** Same policy as getBranchConflictKindViaExec, but a probe that could not decide is 'unknown', not free.
 * A known conflict still wins over 'unknown'. */
export async function getBranchConflictKindStrictViaExec(
  exec: ExactRefProbeExec,
  branchName: string,
  allowedBaseRef?: string,
  options: ExactRefProbeExecOptions = {},
  batchedExec?: ExactRefProbeStdinExec
): Promise<StrictBranchConflictKind | null> {
  if (!canQueryRemoteBranchName(branchName)) {
    return null
  }
  const localRef = `refs/heads/${branchName}`
  try {
    const presence = await probeLocalBranchRef(exec, localRef, options)
    if (presence === 'present') {
      return 'local'
    }
    let unknown = presence === 'unknown'
    const remoteNames = await readRemoteNames(exec, options)
    const knownRemoteNames = remoteNames ?? []
    const candidateRefs = buildRemoteBranchConflictRefs(
      knownRemoteNames,
      branchName,
      allowedBaseRef
    )
    const remoteAncestorRefs = buildRemoteAncestorConflictRefs(knownRemoteNames, branchName)
    try {
      const namespaceConflict = await getNamespaceConflictKind(
        exec,
        branchName,
        knownRemoteNames,
        candidateRefs,
        options
      )
      if (namespaceConflict) {
        return namespaceConflict
      }
    } catch (error) {
      if (error instanceof BranchNamespaceConflictError) {
        throw error
      }
      unknown = true
    }
    if (remoteNames === null) {
      return 'unknown'
    }
    if (candidateRefs.length > 0 || remoteAncestorRefs.size > 0) {
      const remote = await probeFirstRemoteConflictRef(
        exec,
        batchedExec,
        [...candidateRefs, ...remoteAncestorRefs.keys()],
        options
      )
      if (remote.foundRef !== null) {
        const blockingAncestor = remoteAncestorRefs.get(remote.foundRef)
        if (blockingAncestor !== undefined) {
          throw new BranchNamespaceConflictError(branchName, blockingAncestor, 'remote')
        }
        return 'remote'
      }
      unknown ||= remote.unknown
    }
    return unknown ? 'unknown' : null
  } catch (error) {
    if (error instanceof BranchNamespaceConflictError) {
      throw error
    }
    return 'unknown'
  }
}

function localGitProbeExec(path: string, options: LocalGitExecOptions) {
  const execOptions = gitExecOptions(path, options)
  return (
    argv: string[],
    commandOptions?: ExactRefProbeExecOptions & { stdin?: string }
  ): Promise<{ stdout: string }> =>
    gitExecFileAsync(argv, {
      ...execOptions,
      ...(commandOptions?.maxBuffer === undefined ? {} : { maxBuffer: commandOptions.maxBuffer }),
      ...(commandOptions?.timeoutMs === undefined ? {} : { timeout: commandOptions.timeoutMs }),
      ...(commandOptions?.stdin === undefined ? {} : { stdin: commandOptions.stdin })
    })
}

export function getBranchConflictKindStrict(
  path: string,
  branchName: string,
  allowedBaseRef?: string,
  options: LocalGitExecOptions = {}
): Promise<StrictBranchConflictKind | null> {
  const runLocalGit = localGitProbeExec(path, options)
  return getBranchConflictKindStrictViaExec(
    runLocalGit,
    branchName,
    allowedBaseRef,
    {},
    runLocalGit
  )
}

export function getBranchConflictKind(
  path: string,
  branchName: string,
  allowedBaseRef?: string,
  options: LocalGitExecOptions = {},
  allowLocalBranch?: () => Promise<boolean>
): Promise<BranchConflictKind | null> {
  const runLocalGit = localGitProbeExec(path, options)
  return getBranchConflictKindViaExec(
    runLocalGit,
    branchName,
    allowedBaseRef,
    {},
    runLocalGit,
    allowLocalBranch
  )
}
