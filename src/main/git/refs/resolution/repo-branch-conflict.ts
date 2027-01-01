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

type RemoteConflictProbe = {
  /** Remote refs that hold the branch name itself. */
  candidateRefs: string[]
  /** Remote refs that block the name because they are a parent of it, with that branch's name. */
  ancestorRefs: ReadonlyMap<string, string>
  /** Null when there is no ref to look for. */
  probe: ReturnType<typeof probeFirstRemoteConflictRef> | null
}

/** Starts the exact remote lookups, so they overlap the combined local + remote-descendant `for-each-ref` scan. */
function startRemoteConflictProbe(
  exec: ExactRefProbeExec,
  batchedExec: ExactRefProbeStdinExec | undefined,
  remoteNames: readonly string[],
  remoteBranchNames: readonly string[],
  allowedBaseRef: string | undefined,
  options: ExactRefProbeExecOptions
): RemoteConflictProbe {
  const candidateRefs = buildRemoteBranchConflictRefs(
    remoteNames,
    remoteBranchNames,
    allowedBaseRef
  )
  const ancestorRefs = buildRemoteAncestorConflictRefs(remoteNames, remoteBranchNames)
  const probeRefs = [...candidateRefs, ...ancestorRefs.keys()]
  const probe =
    probeRefs.length > 0 ? probeFirstRemoteConflictRef(exec, batchedExec, probeRefs, options) : null
  void probe?.catch(() => {})
  return { candidateRefs, ancestorRefs, probe }
}

/** Throws when a parent branch blocks the name, so the caller can flatten it. */
function hasLocalNamespaceConflict(
  branchName: string,
  { ancestorBlocker, namespaceConflict }: BranchRefsInspection
): boolean {
  if (ancestorBlocker) {
    throw new BranchNamespaceConflictError(
      branchName,
      ancestorBlocker.slice('refs/heads/'.length),
      'local'
    )
  }
  return namespaceConflict
}

/** Throws when the found ref is a parent branch, so the caller can flatten the name. */
function remoteConflict(
  branchName: string,
  foundRef: string,
  ancestorRefs: RemoteConflictProbe['ancestorRefs']
): 'remote' {
  const blockingAncestor = ancestorRefs.get(foundRef)
  if (blockingAncestor !== undefined) {
    throw new BranchNamespaceConflictError(branchName, blockingAncestor, 'remote')
  }
  return 'remote'
}

/** Preserve exact-ref behavior if the full `for-each-ref` scan failed. */
async function localConflictWithoutScan(
  exec: ExactRefProbeExec,
  localRef: string,
  scanError: unknown,
  options: ExactRefProbeExecOptions,
  allowLocalBranch?: () => Promise<boolean>
): Promise<'local' | null> {
  let presence = await probeLocalBranchRef(exec, localRef, options)
  if (allowLocalBranch && presence !== 'absent') {
    if (await allowLocalBranch()) {
      return null
    }
    presence = await probeLocalBranchRef(exec, localRef, options)
  }
  if (presence === 'present') {
    return 'local'
  }
  throw scanError
}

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
  const remote = startRemoteConflictProbe(
    exec,
    batchedExec,
    remoteNames,
    remoteBranchNames,
    allowedBaseRef,
    probeOptions
  )
  let inspected: BranchRefsInspection
  try {
    inspected = await inspectBranchRefs(
      exec,
      branchName,
      remoteBranchNames,
      remoteNames,
      remote.candidateRefs,
      probeOptions
    )
  } catch (scanError) {
    return localConflictWithoutScan(exec, localRef, scanError, probeOptions, allowLocalBranch)
  }
  if (inspected.exactPresent) {
    if (!allowLocalBranch) {
      return 'local'
    }
    if (await allowLocalBranch()) {
      return null
    }
    // Adoption can span ref changes; re-probe before declaring a local conflict.
    if ((await probeLocalBranchRef(exec, localRef, probeOptions)) !== 'absent') {
      return 'local'
    }
  }
  if (hasLocalNamespaceConflict(branchName, inspected)) {
    return 'local'
  }
  if (inspected.remoteDescendantConflict) {
    return 'remote'
  }
  if (!remote.probe) {
    return null
  }
  let foundRef: string | null
  try {
    foundRef = (await remote.probe).foundRef
  } catch {
    return null
  }
  return foundRef === null ? null : remoteConflict(branchName, foundRef, remote.ancestorRefs)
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
    const remoteRefs = startRemoteConflictProbe(
      exec,
      batchedExec,
      knownRemoteNames,
      remoteBranchNames,
      allowedBaseRef,
      options
    )

    let unknown = false
    let remoteDescendantConflict = false
    try {
      const inspected = await inspectBranchRefs(
        exec,
        branchName,
        remoteBranchNames,
        knownRemoteNames,
        remoteRefs.candidateRefs,
        options
      )
      if (inspected.exactPresent) {
        return 'local'
      }
      if (hasLocalNamespaceConflict(branchName, inspected)) {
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
    if (remoteRefs.probe) {
      const remote = await remoteRefs.probe
      if (remote.foundRef !== null) {
        return remoteConflict(branchName, remote.foundRef, remoteRefs.ancestorRefs)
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
