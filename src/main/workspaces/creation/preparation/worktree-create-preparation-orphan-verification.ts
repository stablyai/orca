import { join, posix, win32 } from 'node:path'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { isWindowsAbsolutePathLike } from '#shared/file-access/cross-platform-path'
import { parseGitdirMarkerPayload } from '#shared/git/metadata/gitdir-marker-payload'
import {
  resolveGitMetadataPath,
  resolveWorktreeHostPath,
  type GitMetadataPathOptions
} from '#shared/git/metadata/git-metadata-path'
import { lstatBigInt, readUtf8File } from '../../../filesystem/asar-transparent-fs'
import { toHostFilesystemPath } from '../../../filesystem/host-tree-removal'
import {
  areWorktreePathsEqual,
  isWorktreePathDescendant
} from '../../../git/worktrees/catalog/worktree-path-comparison'
import { listWorktreesStrict } from '../../../git/worktrees/catalog/worktree-listing'
import { listWorktreeGraphSharedStrict } from '../../../git/worktrees/catalog/worktree-scan-cache'
import {
  canonicalPreparationHostKey,
  parsePreparationOwnershipMarker,
  type PreparationCheckoutIdentity,
  type PreparationOwnershipMarker
} from '../../../git/worktrees/creation/worktree-preparation-ownership-marker'
import {
  getErrorCode,
  type AddWorktreeOptions
} from '../../../git/worktrees/worktree-operation-options'
import { blockedWslDistroForPath } from '../../../wsl/filesystem/wsl-unc-access-gate'

export const MAX_PREPARATION_MARKER_BYTES = 4096n

export type VerifiedOrphanCandidate = {
  preparationId: string
  markerPath: string
  markerStat: { dev: bigint; ino: bigint }
  marker: PreparationOwnershipMarker
  expectedIdentity: PreparationCheckoutIdentity
  entryWorktreePath: string
  hostEntryPath: string
}

export async function isOrphanPathMissing(
  targetPath: string,
  signal: AbortSignal
): Promise<boolean> {
  try {
    await waitForPromiseWithSignal(lstatBigInt(toHostFilesystemPath(targetPath)), signal)
    return false
  } catch (error) {
    return getErrorCode(error) === 'ENOENT'
  }
}

export function matchesCheckoutIdentity(
  stat: {
    isDirectory(): boolean
    isSymbolicLink(): boolean
    dev: bigint
    ino: bigint
    birthtimeNs: bigint
  },
  expected: PreparationCheckoutIdentity
): boolean {
  if (!stat.isDirectory() || stat.isSymbolicLink() || stat.ino <= 0n) {
    return false
  }
  const currentBirthtime = stat.birthtimeNs > 0n ? stat.birthtimeNs : 0n
  return (
    stat.dev === expected.dev &&
    stat.ino === expected.ino &&
    (expected.birthtimeNs === 0n ||
      currentBirthtime === 0n ||
      currentBirthtime === expected.birthtimeNs)
  )
}

type GitPointerCheck = {
  entryWorktreePath: string
  hostEntryPath: string
  canonicalCommonDir: string
  options: AddWorktreeOptions
  metadataOptions: GitMetadataPathOptions
  signal: AbortSignal
}

export async function hasLiveGitPointer({
  entryWorktreePath,
  hostEntryPath,
  canonicalCommonDir,
  options,
  metadataOptions,
  signal
}: GitPointerCheck): Promise<boolean> {
  const gitFilePath = toHostFilesystemPath(join(hostEntryPath, '.git'))
  let gitStat
  try {
    gitStat = await waitForPromiseWithSignal(lstatBigInt(gitFilePath), signal)
  } catch (error) {
    // Missing `.git` is expected after partial removal when the durable ownership marker matches.
    return getErrorCode(error) !== 'ENOENT'
  }
  if (
    !gitStat.isFile() ||
    gitStat.isSymbolicLink() ||
    gitStat.size > MAX_PREPARATION_MARKER_BYTES
  ) {
    return true
  }
  let content: string
  try {
    content = await waitForPromiseWithSignal(readUtf8File(gitFilePath), signal)
  } catch {
    return true
  }
  const marker = parseGitdirMarkerPayload(content)
  if (!marker) {
    return true
  }
  const pointedAdmin = resolveGitMetadataPath(entryWorktreePath, marker, metadataOptions)
  if (!pointedAdmin || (await blockedWslDistroForPath(pointedAdmin, options.wslDistro))) {
    return true
  }
  if (!(await isOrphanPathMissing(pointedAdmin, signal))) {
    return true
  }
  const pathApi = isWindowsAbsolutePathLike(pointedAdmin) ? win32 : posix
  const adminName = pathApi.basename(pointedAdmin)
  const worktreesDir = pathApi.dirname(pointedAdmin)
  const worktreesSegment = pathApi.basename(worktreesDir)
  const validSegment = isWindowsAbsolutePathLike(pointedAdmin)
    ? worktreesSegment.toLowerCase() === 'worktrees'
    : worktreesSegment === 'worktrees'
  if (!adminName || adminName === '.' || adminName === '..' || !validSegment) {
    return true
  }
  const commonParent = pathApi.dirname(worktreesDir)
  return (await canonicalPreparationHostKey(commonParent, signal)) !== canonicalCommonDir
}

export async function hasRegisteredMatchOrDescendant(
  repoPath: string,
  targetPaths: readonly string[],
  options: AddWorktreeOptions,
  metadataOptions: GitMetadataPathOptions,
  signal: AbortSignal,
  freshListing = false
): Promise<boolean> {
  const listOptions = { ...options, signal, includeCreatePreparations: true }
  const listed = freshListing
    ? await listWorktreesStrict(repoPath, listOptions)
    : await listWorktreeGraphSharedStrict(repoPath, listOptions)
  const targetKeys = await Promise.all(
    targetPaths.map((targetPath) => canonicalPreparationHostKey(targetPath, signal))
  )
  for (const row of listed) {
    signal.throwIfAborted()
    const rowHost = resolveWorktreeHostPath(row.path, metadataOptions)
    if (!rowHost) {
      return true
    }
    for (const targetPath of targetPaths) {
      if (
        areWorktreePathsEqual(rowHost, targetPath) ||
        isWorktreePathDescendant(rowHost, targetPath)
      ) {
        return true
      }
    }
    if (await blockedWslDistroForPath(rowHost, options.wslDistro)) {
      return true
    }
    const rowKey = await canonicalPreparationHostKey(rowHost, signal)
    for (const targetKey of targetKeys) {
      if (areWorktreePathsEqual(rowKey, targetKey) || isWorktreePathDescendant(rowKey, targetKey)) {
        return true
      }
    }
  }
  return false
}

export async function verifyParentAndMarkerUnchanged(params: {
  prepRootFsPath: string
  prepRootStat: { dev: bigint; ino: bigint }
  candidate: VerifiedOrphanCandidate
  machine: string
  canonicalCommonDir: string
  signal: AbortSignal
}): Promise<boolean> {
  const { prepRootFsPath, prepRootStat, candidate, machine, canonicalCommonDir, signal } = params
  try {
    const currentPrepRoot = await waitForPromiseWithSignal(lstatBigInt(prepRootFsPath), signal)
    if (
      !currentPrepRoot.isDirectory() ||
      currentPrepRoot.isSymbolicLink() ||
      currentPrepRoot.dev !== prepRootStat.dev ||
      currentPrepRoot.ino !== prepRootStat.ino
    ) {
      return false
    }
    const currentMarkerStat = await waitForPromiseWithSignal(
      lstatBigInt(candidate.markerPath),
      signal
    )
    if (
      !currentMarkerStat.isFile() ||
      currentMarkerStat.isSymbolicLink() ||
      currentMarkerStat.size > MAX_PREPARATION_MARKER_BYTES ||
      currentMarkerStat.dev !== candidate.markerStat.dev ||
      currentMarkerStat.ino !== candidate.markerStat.ino
    ) {
      return false
    }
    const currentMarker = parsePreparationOwnershipMarker(
      await waitForPromiseWithSignal(readUtf8File(candidate.markerPath), signal)
    )
    return Boolean(
      currentMarker &&
      currentMarker.preparationId === candidate.marker.preparationId &&
      currentMarker.machine === machine &&
      currentMarker.repoCommonDir === canonicalCommonDir &&
      currentMarker.checkoutIdentity === candidate.marker.checkoutIdentity &&
      currentMarker.lockReason === candidate.marker.lockReason
    )
  } catch {
    return false
  }
}

/** Runs slow registration checks first, then immediately revalidates parent, marker, checkout, and `.git`. */
export async function verifyOrphanCandidateSafeToDelete(params: {
  repoPath: string
  prepRootFsPath: string
  prepRootStat: { dev: bigint; ino: bigint }
  candidate: VerifiedOrphanCandidate
  treeWorktreePath?: string
  treeHostPath?: string
  registeredTargetPaths?: readonly string[]
  freshListing?: boolean
  machine: string
  canonicalCommonDir: string
  options: AddWorktreeOptions
  metadataOptions: GitMetadataPathOptions
  signal: AbortSignal
}): Promise<boolean> {
  const {
    repoPath,
    prepRootFsPath,
    prepRootStat,
    candidate,
    treeWorktreePath = candidate.entryWorktreePath,
    treeHostPath = candidate.hostEntryPath,
    registeredTargetPaths = [candidate.hostEntryPath],
    freshListing = false,
    machine,
    canonicalCommonDir,
    options,
    metadataOptions,
    signal
  } = params
  try {
    if (
      await hasRegisteredMatchOrDescendant(
        repoPath,
        registeredTargetPaths,
        options,
        metadataOptions,
        signal,
        freshListing
      )
    ) {
      return false
    }
    if (
      !(await verifyParentAndMarkerUnchanged({
        prepRootFsPath,
        prepRootStat,
        candidate,
        machine,
        canonicalCommonDir,
        signal
      }))
    ) {
      return false
    }
    const currentEntryStat = await waitForPromiseWithSignal(
      lstatBigInt(toHostFilesystemPath(treeHostPath)),
      signal
    )
    if (!matchesCheckoutIdentity(currentEntryStat, candidate.expectedIdentity)) {
      return false
    }
    return !(await hasLiveGitPointer({
      entryWorktreePath: treeWorktreePath,
      hostEntryPath: treeHostPath,
      canonicalCommonDir,
      options,
      metadataOptions,
      signal
    }))
  } catch {
    return false
  }
}
