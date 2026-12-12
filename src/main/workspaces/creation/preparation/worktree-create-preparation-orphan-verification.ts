import { join, posix, win32 } from 'node:path'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import { isWindowsAbsolutePathLike } from '../../../../shared/file-access/cross-platform-path'
import { parseGitdirMarkerPayload } from '../../../../shared/git/metadata/gitdir-marker-payload'
import {
  resolveGitMetadataPath,
  resolveWorktreeHostPath,
  type GitMetadataPathOptions
} from '../../../../shared/git/metadata/git-metadata-path'
import { lstatBigInt, readUtf8File } from '../../../filesystem/asar-transparent-fs'
import { toHostFilesystemPath } from '../../../filesystem/host-tree-removal'
import {
  areWorktreePathsEqual,
  isWorktreePathDescendant
} from '../../../git/worktrees/catalog/worktree-path-comparison'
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

function matchesCheckoutIdentity(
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

async function hasLiveGitPointer(
  entryWorktreePath: string,
  hostEntryPath: string,
  canonicalCommonDir: string,
  metadataOptions: GitMetadataPathOptions,
  signal: AbortSignal
): Promise<boolean> {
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
  if (!pointedAdmin || !(await isOrphanPathMissing(pointedAdmin, signal))) {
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
  return (await canonicalPreparationHostKey(commonParent)) !== canonicalCommonDir
}

async function hasRegisteredMatchOrDescendant(
  repoPath: string,
  hostEntryPath: string,
  options: AddWorktreeOptions,
  metadataOptions: GitMetadataPathOptions,
  signal: AbortSignal
): Promise<boolean> {
  const listed = await listWorktreeGraphSharedStrict(repoPath, {
    ...options,
    signal,
    includeCreatePreparations: true
  })
  const entryKey = await canonicalPreparationHostKey(hostEntryPath)
  for (const row of listed) {
    signal.throwIfAborted()
    const rowHost = resolveWorktreeHostPath(row.path, metadataOptions)
    if (!rowHost) {
      return true
    }
    if (
      areWorktreePathsEqual(rowHost, hostEntryPath) ||
      isWorktreePathDescendant(rowHost, hostEntryPath)
    ) {
      return true
    }
    const rowKey = await canonicalPreparationHostKey(rowHost)
    if (areWorktreePathsEqual(rowKey, entryKey) || isWorktreePathDescendant(rowKey, entryKey)) {
      return true
    }
  }
  return false
}

/** Revalidates parent, marker, checkout identity, `.git` target, and strict Git registrations before each delete pass. */
export async function verifyOrphanCandidateSafeToDelete(params: {
  repoPath: string
  prepRootFsPath: string
  prepRootStat: { dev: bigint; ino: bigint }
  candidate: VerifiedOrphanCandidate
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
    machine,
    canonicalCommonDir,
    options,
    metadataOptions,
    signal
  } = params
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
    if (
      !currentMarker ||
      currentMarker.preparationId !== candidate.marker.preparationId ||
      currentMarker.machine !== machine ||
      currentMarker.repoCommonDir !== canonicalCommonDir ||
      currentMarker.checkoutIdentity !== candidate.marker.checkoutIdentity
    ) {
      return false
    }
    const currentEntryStat = await waitForPromiseWithSignal(
      lstatBigInt(toHostFilesystemPath(candidate.hostEntryPath)),
      signal
    )
    if (!matchesCheckoutIdentity(currentEntryStat, candidate.expectedIdentity)) {
      return false
    }
    if (
      await hasLiveGitPointer(
        candidate.entryWorktreePath,
        candidate.hostEntryPath,
        canonicalCommonDir,
        metadataOptions,
        signal
      )
    ) {
      return false
    }
    return !(await hasRegisteredMatchOrDescendant(
      repoPath,
      candidate.hostEntryPath,
      options,
      metadataOptions,
      signal
    ))
  } catch {
    return false
  }
}
