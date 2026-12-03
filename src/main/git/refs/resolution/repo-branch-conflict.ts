import { WorktreeCreateCollisionError } from '../../../../shared/new-workspace/worktree-create-collision'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import {
  buildRemoteBranchConflictRefs,
  canQueryRemoteBranchName,
  inspectLocalBranchRefs,
  listRemoteNamesViaExec,
  probeAnyRemoteConflictRef,
  probeLocalBranchRef,
  readRemoteNames,
  type LocalRefsInspection
} from './branch-conflict-ref-probes'
import type {
  ExactRefProbeExec,
  ExactRefProbeExecOptions,
  ExactRefProbeStdinExec
} from './exact-ref-probe'
import { gitExecOptions, type LocalGitExecOptions } from './repo-default-base-ref'

export { foldGitRefNameCase } from './branch-conflict-ref-probes'

export type BranchConflictKind = 'local' | 'remote'
/** Exact-name creates must refuse when a probe could not decide. */
export type StrictBranchConflictKind = BranchConflictKind | 'unknown'

class BranchNamespaceConflictError extends WorktreeCreateCollisionError {}

function ancestorBlockerError(ref: string, blockerRef: string): BranchNamespaceConflictError {
  return new BranchNamespaceConflictError(
    `Branch "${ref.slice('refs/heads/'.length)}" is blocked by existing branch "${blockerRef.slice('refs/heads/'.length)}". Pick a different branch name.`
  )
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
  // Overlap remote discovery with the local refs scan; one `for-each-ref` answers both exact and case/namespace conflicts.
  const remoteNamesPromise = listRemoteNamesViaExec(exec, probeOptions)
  void remoteNamesPromise.catch(() => {})
  let local: LocalRefsInspection | null = null
  let localScanError: unknown
  try {
    local = await inspectLocalBranchRefs(exec, localRef, probeOptions)
  } catch (error) {
    localScanError = error
  }
  if (local === null) {
    // Preserve exact-ref behavior if the full `for-each-ref` scan failed.
    let presence = await probeLocalBranchRef(exec, localRef, probeOptions)
    if (allowLocalBranch && presence !== 'absent') {
      if (await allowLocalBranch()) {
        return null
      }
      presence = await probeLocalBranchRef(exec, localRef, probeOptions)
    }
    if (presence === 'present') {
      return 'local'
    }
    throw localScanError
  }
  if (local.exactPresent) {
    if (allowLocalBranch) {
      if (await allowLocalBranch()) {
        return null
      }
      // Adoption can span ref changes; re-probe before declaring a local conflict.
      const presence = await probeLocalBranchRef(exec, localRef, probeOptions)
      if (presence === 'present') {
        return 'local'
      }
      if (local.ancestorBlocker) {
        throw ancestorBlockerError(localRef, local.ancestorBlocker)
      }
      if (local.namespaceConflict) {
        return 'local'
      }
    } else {
      return 'local'
    }
  } else {
    if (local.ancestorBlocker) {
      throw ancestorBlockerError(localRef, local.ancestorBlocker)
    }
    if (local.namespaceConflict) {
      return 'local'
    }
  }

  try {
    const remoteNames = await remoteNamesPromise
    const candidateRefs = buildRemoteBranchConflictRefs(remoteNames, branchName, allowedBaseRef)
    if (candidateRefs.length === 0) {
      return null
    }

    const { found: hasRemoteConflict } = await probeAnyRemoteConflictRef(
      exec,
      batchedExec,
      candidateRefs,
      probeOptions
    )

    return hasRemoteConflict ? 'remote' : null
  } catch {
    return null
  }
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
    const remoteNamesPromise = readRemoteNames(exec, options)
    void remoteNamesPromise.catch(() => {})
    let unknown = false
    try {
      const local = await inspectLocalBranchRefs(exec, localRef, options)
      if (local.exactPresent) {
        return 'local'
      }
      if (local.ancestorBlocker) {
        throw ancestorBlockerError(localRef, local.ancestorBlocker)
      }
      if (local.namespaceConflict) {
        return 'local'
      }
    } catch (error) {
      if (error instanceof BranchNamespaceConflictError) {
        throw error
      }
      const presence = await probeLocalBranchRef(exec, localRef, options)
      if (presence === 'present') {
        return 'local'
      }
      unknown = true
    }
    const remoteNames = await remoteNamesPromise
    if (remoteNames === null) {
      return 'unknown'
    }
    const candidateRefs = buildRemoteBranchConflictRefs(remoteNames, branchName, allowedBaseRef)
    if (candidateRefs.length > 0) {
      const remote = await probeAnyRemoteConflictRef(exec, batchedExec, candidateRefs, options)
      if (remote.found) {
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
