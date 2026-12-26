import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import {
  canQueryRemoteBranchName,
  inspectBranchRefs,
  probeFirstRemoteConflictRef,
  probeLocalBranchRef,
  readRemoteNames,
  type BranchRefsInspection
} from './branch-conflict-ref-probes'
import {
  BranchNamespaceConflictError,
  buildRemoteAncestorConflictRefs,
  buildRemoteBranchConflictRefs,
  foldGitRefNameCase,
  resolveBranchConflictOrFlatten
} from './branch-namespace-conflict'
import type {
  ExactRefProbeExec,
  ExactRefProbeExecOptions,
  ExactRefProbeStdinExec
} from './exact-ref-probe'
import { gitExecOptions, type LocalGitExecOptions } from './repo-default-base-ref'

export { BranchNamespaceConflictError, foldGitRefNameCase, resolveBranchConflictOrFlatten }
export type BranchConflictKind = 'local' | 'remote'
/** Exact-name creates must refuse when a probe could not decide. */
export type StrictBranchConflictKind = BranchConflictKind | 'unknown'

/** Run branch-conflict policy through the host that owns Git execution. */
async function getBranchConflictKindViaExec(
  exec: ExactRefProbeExec,
  branchName: string,
  remoteBranchNames: readonly string[],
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
  const remoteNames = (await readRemoteNames(exec, probeOptions)) ?? []
  const candidateRefs = buildRemoteBranchConflictRefs(
    remoteNames,
    remoteBranchNames,
    allowedBaseRef
  )
  const remoteAncestorRefs = buildRemoteAncestorConflictRefs(remoteNames, remoteBranchNames)
  const remoteProbeRefs = [...candidateRefs, ...remoteAncestorRefs.keys()]
  // Overlap exact remote/ancestor probes with the combined local + remote-descendant `for-each-ref` scan.
  const remoteProbePromise =
    remoteProbeRefs.length > 0
      ? probeFirstRemoteConflictRef(exec, batchedExec, remoteProbeRefs, probeOptions)
      : null
  void remoteProbePromise?.catch(() => {})

  let inspected: BranchRefsInspection | null = null
  let localScanError: unknown
  try {
    inspected = await inspectBranchRefs(
      exec,
      branchName,
      remoteBranchNames,
      remoteNames,
      candidateRefs,
      probeOptions
    )
  } catch (error) {
    localScanError = error
  }
  if (inspected === null) {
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
  if (inspected.exactPresent) {
    if (allowLocalBranch) {
      if (await allowLocalBranch()) {
        return null
      }
      // Adoption can span ref changes; re-probe before declaring a local conflict.
      const presence = await probeLocalBranchRef(exec, localRef, probeOptions)
      if (presence !== 'absent') {
        return 'local'
      }
    } else {
      return 'local'
    }
  }
  if (inspected.ancestorBlocker) {
    throw new BranchNamespaceConflictError(
      branchName,
      inspected.ancestorBlocker.slice('refs/heads/'.length),
      'local'
    )
  }
  if (inspected.namespaceConflict) {
    return 'local'
  }
  if (inspected.remoteDescendantConflict) {
    return 'remote'
  }
  if (!remoteProbePromise) {
    return null
  }
  let foundRemoteRef: string | null = null
  try {
    const probe = await remoteProbePromise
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
async function getBranchConflictKindStrictViaExec(
  exec: ExactRefProbeExec,
  branchName: string,
  remoteBranchNames: readonly string[],
  allowedBaseRef?: string,
  options: ExactRefProbeExecOptions = {},
  batchedExec?: ExactRefProbeStdinExec
): Promise<StrictBranchConflictKind | null> {
  if (!canQueryRemoteBranchName(branchName)) {
    return null
  }
  const localRef = `refs/heads/${branchName}`
  try {
    const remoteNames = await readRemoteNames(exec, options)
    const knownRemoteNames = remoteNames ?? []
    const candidateRefs = buildRemoteBranchConflictRefs(
      knownRemoteNames,
      remoteBranchNames,
      allowedBaseRef
    )
    const remoteAncestorRefs = buildRemoteAncestorConflictRefs(knownRemoteNames, remoteBranchNames)
    const remoteProbeRefs = [...candidateRefs, ...remoteAncestorRefs.keys()]
    const remoteProbePromise =
      remoteNames !== null && remoteProbeRefs.length > 0
        ? probeFirstRemoteConflictRef(exec, batchedExec, remoteProbeRefs, options)
        : null
    void remoteProbePromise?.catch(() => {})

    let unknown = false
    let remoteDescendantConflict = false
    try {
      const inspected = await inspectBranchRefs(
        exec,
        branchName,
        remoteBranchNames,
        knownRemoteNames,
        candidateRefs,
        options
      )
      if (inspected.exactPresent) {
        return 'local'
      }
      if (inspected.ancestorBlocker) {
        throw new BranchNamespaceConflictError(
          branchName,
          inspected.ancestorBlocker.slice('refs/heads/'.length),
          'local'
        )
      }
      if (inspected.namespaceConflict) {
        return 'local'
      }
      remoteDescendantConflict = inspected.remoteDescendantConflict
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
    if (remoteDescendantConflict) {
      return 'remote'
    }
    if (remoteNames === null) {
      return 'unknown'
    }
    if (remoteProbePromise) {
      const remote = await remoteProbePromise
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
  options: LocalGitExecOptions = {},
  remoteBranchNames: readonly string[] = [branchName]
): Promise<StrictBranchConflictKind | null> {
  const runLocalGit = localGitProbeExec(path, options)
  return getBranchConflictKindStrictViaExec(
    runLocalGit,
    branchName,
    remoteBranchNames,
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
  allowLocalBranch?: () => Promise<boolean>,
  /** Every spelling that counts as taken on a remote. */
  remoteBranchNames: readonly string[] = [branchName]
): Promise<BranchConflictKind | null> {
  const runLocalGit = localGitProbeExec(path, options)
  return getBranchConflictKindViaExec(
    runLocalGit,
    branchName,
    remoteBranchNames,
    allowedBaseRef,
    {},
    runLocalGit,
    allowLocalBranch
  )
}
